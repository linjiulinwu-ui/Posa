package com.posa.app;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.FrameLayout;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import org.json.JSONObject;
import org.json.JSONArray;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/assets/index.html";
    private static final int SAVE_IMAGE = 71;
    private static final int PICK_REFERENCES = 72;
    private ValueCallback<Uri[]> fileCallback;
    private final ExecutorService workers = Executors.newFixedThreadPool(2);
    // 审计与文件写入用单线程队列：调用线程立即返回，绝不为落盘等待。
    private final ExecutorService audit = Executors.newSingleThreadExecutor();
    private static final long READ_CAP = 64L * 1024 * 1024;
    private static final long WRITE_CAP = 16L * 1024 * 1024;
    private static final int LIST_CAP = 5000;
    private final Map<String,String> keys = new HashMap<>();
    // 进行中的流式连接：取消按钮靠它真的断开上游，而不是只把界面关掉。
    private final Map<String,HttpURLConnection> activeCompletions = new HashMap<>();
    private final Map<String,String> chatEndpoints = new HashMap<>();
    private final Map<String,String> modelEndpoints = new HashMap<>();
    private String provider = "deepseek";
    private URL aiReportEndpoint;
    private volatile BetaInvite betaInvite;
    private WebView web;
    private Runnable unregisterBack;
    private boolean evaluatingBack;
    private byte[] pendingFile;
    private String pendingId;

    @Override public void onCreate(Bundle state) {
        // Key 长期保存：先从应用私有存储读回来，App 重启不需要重填。
        super.onCreate(state);
        loadProviderRegistry();
        loadAiReportEndpoint();
        if (friendsBeta()) betaInvite = BetaInvite.load(this);
        else loadStoredKeys();
        getWindow().setStatusBarColor(Color.parseColor("#F3F6FC"));
        getWindow().setNavigationBarColor(Color.parseColor("#F3F6FC"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#F3F6FC"));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(new Bridge(), "FigureNative");
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params){
                if (fileCallback != null) {
                    callback.onReceiveValue(null);
                    return true;
                }
                fileCallback=callback;
                try {
                    boolean multiple=params!=null&&params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE;
                    Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    boolean glb = params != null && java.util.Arrays.toString(params.getAcceptTypes()).contains("gltf");
                    intent.setType(glb ? "*/*" : "image/*");
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,multiple);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    if(!glb&&!multiple&&Build.VERSION.SDK_INT>=33){
                        Intent picker=new Intent("android.provider.action.PICK_IMAGES").setType("image/*");
                        try {
                            startActivityForResult(picker,PICK_REFERENCES);
                            return true;
                        } catch(android.content.ActivityNotFoundException unavailable){
                            // Devices without a photo picker can still choose from the system document picker.
                        }
                    }
                    startActivityForResult(intent,PICK_REFERENCES);
                } catch(Exception error){fileCallback.onReceiveValue(null);fileCallback=null;}
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return !trusted(req.getUrl());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                String scheme = req.getUrl().getScheme();
                if ("blob".equals(scheme) || "data".equals(scheme)) return null;
                if (!trusted(req.getUrl())) {
                    return new WebResourceResponse("text/plain", "utf-8",
                        404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
                }
                try {
                    String asset=req.getUrl().getPath().substring("/assets/".length());
                    String mime=asset.endsWith(".wasm")?"application/wasm":asset.endsWith(".task")||asset.endsWith(".tflite")?"application/octet-stream":asset.endsWith(".glb")?"model/gltf-binary":asset.endsWith(".mjs")||asset.endsWith(".js")?"text/javascript":asset.endsWith(".css")?"text/css":asset.endsWith(".json")?"application/json":asset.endsWith(".png")?"image/png":"text/html";
                    return new WebResourceResponse(mime,mime.equals("application/wasm")||mime.equals("application/octet-stream")?null:"utf-8",getAssets().open(asset));
                } catch (Exception error) {
                    return new WebResourceResponse("text/plain", "utf-8",
                        503, "Unavailable", null, new ByteArrayInputStream(new byte[0]));
                }
            }
        });
        if (Build.VERSION.SDK_INT >= 30) installInsetAwareContent();
        else setContentView(web);
        if (Build.VERSION.SDK_INT >= 33) registerSystemBack();
        web.loadUrl(START);
    }

    @android.annotation.TargetApi(30)
    private void installInsetAwareContent() {
        getWindow().setDecorFitsSystemWindows(false);
        FrameLayout content = new FrameLayout(this);
        content.setBackgroundColor(Color.parseColor("#F3F6FC"));
        content.addView(web, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        int system = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
        int handled = system | WindowInsets.Type.ime();
        content.setOnApplyWindowInsetsListener((view, windowInsets) -> {
            // The union takes the largest inset on each edge, so the IME and navigation bar are not added together.
            Insets padding = windowInsets.getInsets(handled);
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
            // Continue dispatching updates so WebView can drop previous insets when the keyboard closes.
            return new WindowInsets.Builder(windowInsets)
                .setInsets(handled, Insets.NONE)
                .setInsetsIgnoringVisibility(system, Insets.NONE)
                .build();
        });
        setContentView(content);
        content.requestApplyInsets();
    }

    @android.annotation.TargetApi(33)
    private void registerSystemBack() {
        OnBackInvokedDispatcher dispatcher = getOnBackInvokedDispatcher();
        OnBackInvokedCallback callback = this::navigateBack;
        dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
        unregisterBack = () -> dispatcher.unregisterOnBackInvokedCallback(callback);
    }

    private boolean trusted(Uri uri){
        if(!"https".equals(uri.getScheme())||!HOST.equals(uri.getHost()))return false;
        String path=uri.getPath();
        if(path==null||path.contains("..")||path.contains("\\"))return false;
        // 角色模型放在 assets/models/ 下，页面按需 fetch；其余路径仍然只放行页面与工坊。
        return path.equals("/assets/index.html")||path.startsWith("/assets/studio/")||path.startsWith("/assets/models/");
    }

    private JSONObject json(String key, Object value) {
        JSONObject result = new JSONObject();
        try { result.put(key, value); } catch (Exception ignored) {}
        return result;
    }

    private void complete(String id, int status, JSONObject data) {
        JSONObject detail = json("id", id);
        try { detail.put("status", status); detail.put("data", data); } catch (Exception ignored) {}
        final String script = "(function(){var d="+detail.toString()+";window.dispatchEvent(new CustomEvent('posa-native-result',{detail:d}));document.querySelectorAll('iframe').forEach(function(f){try{if(f.contentWindow.location.origin===location.origin)f.contentWindow.dispatchEvent(new f.contentWindow.CustomEvent('posa-native-result',{detail:d}));}catch(e){}});})();";
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed()) web.evaluateJavascript(script, null);
        });
    }

    private boolean friendsBeta() { return "com.posa.app.beta".equals(getPackageName()); }

    // keyPersisted：当前服务商的 Key 是否已加密落盘；加密不可用时只留在内存里，重启需重填。
    private final java.util.Set<String> unsealedProviders = new java.util.HashSet<>();
    // keyReset：曾经保存的 Key 解不开（例如系统密钥库被清空），已删除，需要重新填写。
    private final java.util.Set<String> resetProviders = new java.util.HashSet<>();

    private synchronized JSONObject status() {
        JSONObject result = json("provider", provider);
        try { result.put("configured", friendsBeta() ? betaInvite != null : keys.containsKey(provider)); } catch (Exception ignored) {}
        try { result.put("keyPersisted", friendsBeta() || (keys.containsKey(provider) && !unsealedProviders.contains(provider))); } catch (Exception ignored) {}
        try { result.put("keyEncrypted", true); } catch (Exception ignored) {}
        try { if (resetProviders.contains(provider)) result.put("keyReset", true); } catch (Exception ignored) {}
        return result;
    }

    // ---- Key 长期保存（应用私有 SharedPreferences，Android Keystore 加密）---------
    // SharedPreferences 里只存 SecretBox 密文；密钥在系统密钥库里，不可导出。
    // 旧版本留下的明文 Key：首次读取时加密写回并覆盖明文。
    private String storedKey(String provider) {
        String raw;
        try { raw = getSharedPreferences("posa.keys", MODE_PRIVATE).getString(provider, null); }
        catch (Exception ignored) { return null; }
        if (raw == null || raw.isEmpty()) return null;
        if (SecretBox.isSealed(raw)) {
            try { return SecretBox.open(raw); }
            catch (Exception broken) {
                // 解不开就删掉，绝不回退成明文；界面通过 keyReset 提示用户重填。
                try { getSharedPreferences("posa.keys", MODE_PRIVATE).edit().remove(provider).apply(); } catch (Exception ignored) {}
                resetProviders.add(provider);
                return null;
            }
        }
        // 旧明文：迁移为密文。迁移失败时删除明文，只在本次运行的内存里保留。
        storeKey(provider, raw);
        return raw;
    }

    private void storeKey(String provider, String key) {
        boolean committed = false;
        try {
            android.content.SharedPreferences prefs = getSharedPreferences("posa.keys", MODE_PRIVATE);
            String sealed;
            try {
                sealed = SecretBox.seal(key);
            } catch (Exception sealFailed) {
                // Drop the old stored value if encryption fails. The new key stays in memory.
                prefs.edit().remove(provider).commit();
                sealed = null;
            }
            if (sealed != null) committed = prefs.edit().putString(provider, sealed).commit();
        } catch (Exception ignored) {}
        if (committed) unsealedProviders.remove(provider);
        else unsealedProviders.add(provider);
        resetProviders.remove(provider);
    }

    private void loadProviderRegistry() {
        try (InputStream stream = getAssets().open("api-providers.json")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int n; (n = stream.read(buffer)) != -1;) bytes.write(buffer, 0, n);
            JSONObject registry = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            java.util.Iterator<String> names = registry.keys();
            while (names.hasNext()) {
                String name = names.next();
                JSONObject endpoint = registry.getJSONObject(name);
                chatEndpoints.put(name, endpoint.getString("chatUrl"));
                modelEndpoints.put(name, endpoint.getString("modelsUrl"));
            }
        } catch (Exception ignored) {
            chatEndpoints.put("deepseek", "https://api.deepseek.com/chat/completions");
            modelEndpoints.put("deepseek", "https://api.deepseek.com/models");
        }
    }

    private void loadStoredKeys() {
        String selected = getSharedPreferences("posa.keys", MODE_PRIVATE).getString("_provider", provider);
        if (chatEndpoints.containsKey(selected)) provider = selected;
        for (String name : chatEndpoints.keySet()) {
            String value = storedKey(name);
            if (value != null && !value.isEmpty()) keys.put(name, value);
        }
    }

    private synchronized JSONObject settings(JSONObject data) throws Exception {
        String selected = data.optString("provider", provider);
        if (friendsBeta()) {
            if (!"deepseek".equals(selected)) throw new IllegalArgumentException();
            if (data.has("key") && !data.isNull("key")) {
                String text = data.getString("key").trim();
                BetaInvite next = text.isEmpty() ? null : BetaInvite.parse(text);
                if (next != null) next.verify();
                BetaInvite.save(this, next);
                betaInvite = next;
            }
            return status();
        }
        if (!chatEndpoints.containsKey(selected)) throw new Exception();
        if (data.has("key") && !data.isNull("key")) {
            String key = data.getString("key").trim();
            if (!key.isEmpty() && !key.matches("[!-~]{8,512}")) throw new Exception();
            if (key.isEmpty()) {
                if (!getSharedPreferences("posa.keys", MODE_PRIVATE).edit().remove(selected).commit()) throw new Exception();
                keys.remove(selected);
                unsealedProviders.remove(selected);
                resetProviders.remove(selected);
            }
            else { keys.put(selected, key); storeKey(selected, key); }
        }
        provider = selected;
        getSharedPreferences("posa.keys", MODE_PRIVATE).edit().putString("_provider", selected).apply();
        return status();
    }


    // ---- 2.0 agent 文件面：根固定为 getFilesDir()/agent/。越界返回 403 = no-permission（能力在，是边界在挡），绝不冒充 not-implemented。
    private File agentRoot() {
        File root = new File(getFilesDir(), "agent");
        if (!root.exists()) root.mkdirs();
        return root;
    }

    private String mode() {
        String value = getSharedPreferences("posa.settings", MODE_PRIVATE).getString("posa.permissions", "full");
        return "off".equals(value) || "read-only".equals(value) ? value : "full";
    }

    private File resolveAgentPath(String path) throws SecurityException {
        String raw = path == null ? "" : path.replace('\\', '/').trim();
        boolean escape = raw.isEmpty() || raw.startsWith("/") || raw.startsWith("~") || raw.matches("^[A-Za-z]:.*");
        for (String segment : raw.split("/")) if ("..".equals(segment)) escape = true;
        if (escape) throw new SecurityException("路径越界");
        try {
            File root = agentRoot();
            File target = new File(root, raw);
            String base = root.getCanonicalPath();
            String resolved = target.getCanonicalPath();
            // 规范化之后再判一次前缀：符号链接和 a/b/../c 都在这里被拦住。
            if (!resolved.equals(base) && !resolved.startsWith(base + File.separator)) throw new SecurityException("路径越界");
            return target;
        } catch (java.io.IOException error) {
            throw new SecurityException("路径无法规范化");
        }
    }

    private void fsStat(String id, JSONObject data) throws Exception {
        File file = resolveAgentPath(data.optString("path", ""));
        JSONObject result = json("path", data.optString("path", ""));
        result.put("exists", file.exists());
        result.put("type", file.isDirectory() ? "dir" : "file");
        result.put("bytes", file.isFile() ? file.length() : 0);
        result.put("mtime", file.exists() ? file.lastModified() : 0);
        complete(id, 200, result);
    }

    private void fsRead(String id, JSONObject data) throws Exception {
        File file = resolveAgentPath(data.optString("path", ""));
        if (!file.isFile()) { complete(id, 404, json("error", "文件不存在。")); return; }
        long size = file.length();
        long cap = Math.min(Math.max(data.optLong("maxBytes", READ_CAP), 0), READ_CAP);
        long want = Math.min(size, cap);
        byte[] buffer = new byte[(int) Math.min(want, Integer.MAX_VALUE)];
        int read = 0;
        try (InputStream in = new FileInputStream(file)) {
            while (read < buffer.length) {
                int count = in.read(buffer, read, buffer.length - read);
                if (count < 0) break;
                read += count;
            }
        }
        JSONObject result = json("base64", Base64.encodeToString(read == buffer.length ? buffer : java.util.Arrays.copyOf(buffer, read), Base64.NO_WRAP));
        result.put("bytes", read);
        result.put("mtime", file.lastModified());
        result.put("truncated", want < size);
        complete(id, 200, result);
    }

    private void fsWrite(String id, JSONObject data) throws Exception {
        // 'read-only' / 'off' 档位下写操作返回 403；这是权限问题，不是没有实现。
        if (!"full".equals(mode())) { complete(id, 403, json("error", "权限档位为 " + mode() + "，写操作被拒绝。")); return; }
        File file = resolveAgentPath(data.optString("path", ""));
        byte[] bytes = Base64.decode(data.optString("base64", ""), Base64.DEFAULT);
        if (bytes.length > WRITE_CAP) { complete(id, 413, json("error", "单次写入超过 16 MB。")); return; }
        File parent = file.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) throw new Exception();
        try (OutputStream out = new FileOutputStream(file)) { out.write(bytes); }
        JSONObject result = json("bytes", bytes.length);
        result.put("mtime", file.lastModified());
        complete(id, 200, result);
    }

    private void fsList(String id, JSONObject data) throws Exception {
        File dir = resolveAgentPath(data.optString("path", ""));
        JSONArray entries = new JSONArray();
        if (dir.isDirectory()) {
            File[] children = dir.listFiles();
            if (children != null) {
                java.util.Arrays.sort(children, new java.util.Comparator<File>() {
                    @Override public int compare(File a, File b) { return a.getName().compareTo(b.getName()); }
                });
                for (File child : children) {
                    if (entries.length() >= LIST_CAP) break;
                    JSONObject entry = json("name", child.getName());
                    entry.put("type", child.isDirectory() ? "dir" : "file");
                    entry.put("bytes", child.isFile() ? child.length() : 0);
                    entry.put("mtime", child.lastModified());
                    entries.put(entry);
                }
            }
        }
        JSONObject result = json("entries", entries);
        result.put("truncated", entries.length() >= LIST_CAP);
        complete(id, 200, result);
    }

    private void fsMkdir(String id, JSONObject data) throws Exception {
        if (!"full".equals(mode())) { complete(id, 403, json("error", "权限档位为 " + mode() + "，写操作被拒绝。")); return; }
        File dir = resolveAgentPath(data.optString("path", ""));
        boolean created = dir.isDirectory() || dir.mkdirs();
        JSONObject result = json("path", data.optString("path", ""));
        result.put("created", created);
        complete(id, 200, result);
    }

    private void auditAppend(String id, JSONObject data) throws Exception {
        File file = resolveAgentPath(data.optString("path", "agent/audit.jsonl"));
        final String line = data.optString("line", "");
        if (line.isEmpty() || line.length() > 1000000) { complete(id, 400, json("error", "审计行不合法。")); return; }
        final File target = file;
        {
            // 审计只追加；失败只记日志，绝不回写错误给调用方（审计不能影响主流程）。
            try {
                File parent = target.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                try (OutputStream out = new FileOutputStream(target, true)) {
                    out.write(line.getBytes(StandardCharsets.UTF_8));
                }
            } catch (Exception error) { System.err.println("[posa] audit append failed"); }
        }
        JSONObject result = json("bytes", line.getBytes(StandardCharsets.UTF_8).length);
        result.put("queued", true);
        complete(id, 200, result);
    }

    private void clearAgentFiles(File target) throws java.io.IOException {
        File entry = new File(target.getParentFile().getCanonicalFile(), target.getName());
        if (entry.equals(target.getCanonicalFile()) && target.isDirectory()) {
            File[] children = target.listFiles();
            if (children == null) throw new java.io.IOException("Agent files unavailable");
            for (File child : children) clearAgentFiles(child);
        }
        if (!target.delete() && target.exists()) throw new java.io.IOException("Cannot remove Agent file");
    }

    private void permissionMode(String id) throws Exception {
        JSONObject result = json("mode", mode());
        result.put("source", "shared-preferences");
        complete(id, 200, result);
    }

    // 写入权限档位：以前只有读，用户在对话里说「给你授权」时，自己也没有入口可授权。
    // 现在设置面板能真正改档位，并且重启后仍然有效。
    private void setPermissionMode(String id, JSONObject data) throws Exception {
        String next = data.optString("mode", "");
        if (!"full".equals(next) && !"read-only".equals(next) && !"off".equals(next)) {
            complete(id, 400, json("error", "不支持的权限档位。"));
            return;
        }
        if (!getSharedPreferences("posa.settings", MODE_PRIVATE).edit().putString("posa.permissions", next).commit()) {
            complete(id, 500, json("error", "权限设置保存失败。"));
            return;
        }
        complete(id, 200, json("mode", next));
    }

    public class Bridge {
        @JavascriptInterface public void request(String id, String action, String payload) {
            // fsWrite 的 16 MB 二进制过桥时是 base64（约 21.3 M 字符），只有这一路放宽；其余 action 仍按 1700 万字符上限。
            long payloadCap = "fsWrite".equals(action) ? 24000000L : 17000000L;
            if (id == null || id.length() > 64 || payload == null || payload.length() > payloadCap) return;
            // 取消必须立刻生效，不能排队等线程：否则「取消」按钮会形同虚设。
            if ("cancel".equals(action)) { cancelCompletion(id); return; }
            boolean completionRequest = "completion".equals(action) || "completionStream".equals(action)
                || "webSearch".equals(action) || "webFetch".equals(action) || "models".equals(action);
            if (completionRequest) {
                synchronized (activeCompletions) { activeCompletions.put(id, null); }
            }
            ExecutorService queue = action.startsWith("fs") || action.equals("auditAppend")
                || action.equals("clearAgentFiles") || action.equals("setPermissionMode") ? audit : workers;
            queue.execute(() -> {
                try {
                    JSONObject data = new JSONObject(payload);
                    if (action.equals("status")) complete(id, 200, status());
                    else if (action.equals("settings")) complete(id, 200, settings(data));
                    else if (action.equals("aiReportStatus")) complete(id, 200, json("available", aiReportEndpoint != null));
                    else if (action.equals("submitAiReport")) submitAiReport(id, data);
                    else if (action.equals("completion")) completion(id, data);
                    else if (action.equals("completionStream")) completionStream(id, data);
                    else if (action.equals("models")) models(id, data);
                    else if (action.equals("webSearch")) webSearch(id, data);
                    else if (action.equals("webFetch")) webFetch(id, data);
                    else if (action.equals("savePng")) savePng(id, data);
                    else if (action.equals("saveFeedback")) saveFeedback(id, data);
                    else if (action.equals("inspectRuntime")) inspectRuntime(id);
                    else if (action.equals("fsStat")) fsStat(id, data);
                    else if (action.equals("fsRead")) fsRead(id, data);
                    else if (action.equals("fsWrite")) fsWrite(id, data);
                    else if (action.equals("fsList")) fsList(id, data);
                    else if (action.equals("fsMkdir")) fsMkdir(id, data);
                    else if (action.equals("auditAppend")) auditAppend(id, data);
                    else if (action.equals("clearAgentFiles")) {
                        clearAgentFiles(new File(getFilesDir(), "agent"));
                        JSONObject receipt = json("ok", true);
                        if (data.optBoolean("resetPermission")) {
                            if (!getSharedPreferences("posa.settings", MODE_PRIVATE).edit().remove("posa.permissions").commit()) {
                                complete(id, 500, json("error", "权限设置清理失败。"));
                                return;
                            }
                            receipt.put("permissionReset", true);
                        }
                        complete(id, 200, receipt);
                    }
                    else if (action.equals("permissionMode")) permissionMode(id);
                    else if (action.equals("setPermissionMode")) setPermissionMode(id, data);
                    else complete(id, 404, json("error", "手机接口不存在。"));
                } catch (Exception error) {
                    complete(id, 400, json("error", "操作未完成，请检查输入或网络。"));
                } finally {
                    if (completionRequest) {
                        synchronized (activeCompletions) { activeCompletions.remove(id); }
                    }
                }
            });
        }
    }

    private void completion(String id, JSONObject data) throws Exception {
        String selected = data.getString("provider");
        BetaInvite invite = betaInvite;
        String key;
        synchronized (this) { key = keys.get(selected); }
        if (friendsBeta()) key = invite == null || !"deepseek".equals(selected) ? null : invite.token;
        if (key == null) { complete(id, 503, json("error", "请在设置中填写 API Key。")); return; }
        String endpoint = invite == null ? chatEndpoints.get(selected) : invite.origin + "/chat/completions";
        if (endpoint == null || !selected.equals(provider)) throw new Exception();
        byte[] body = data.getJSONObject("body").toString().getBytes(StandardCharsets.UTF_8);
        if (body.length > 2200000) throw new Exception();
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setInstanceFollowRedirects(false);
        if (!beginCompletion(id, connection)) return;
        try {
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(90000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + key);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) {
                complete(id, 502, json("upstreamStatus", code));
                return;
            }
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                byte[] chunk = new byte[8192];
                int count;
                while ((count = in.read(chunk)) != -1) {
                    if (buffer.size() + count > 1000000) throw new Exception();
                    buffer.write(chunk, 0, count);
                }
            }
            complete(id, 200, new JSONObject(new String(buffer.toByteArray(), StandardCharsets.UTF_8)));
        } catch (java.net.SocketTimeoutException error) {
            complete(id, 504, json("errorCode", "modelTimeout"));
        } catch (java.io.IOException | org.json.JSONException error) {
            complete(id, 502, json("errorCode", "modelConnection"));
        } finally { connection.disconnect(); }
    }

    private void chunk(String id, String text) {
        JSONObject detail = new JSONObject();
        try { detail.put("id", id); detail.put("chunk", text); } catch (Exception ignored) {}
        final String script = "(function(){var d="+detail.toString()+";window.dispatchEvent(new CustomEvent('posa-native-chunk',{detail:d}));document.querySelectorAll('iframe').forEach(function(f){try{if(f.contentWindow.location.origin===location.origin)f.contentWindow.dispatchEvent(new f.contentWindow.CustomEvent('posa-native-chunk',{detail:d}));}catch(e){}});})();";
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed()) web.evaluateJavascript(script, null);
        });
    }

    // 流式完成：逐段把 SSE 原文推给页面，页面侧用协议层解析器还原成一次性结果。
    // 非流式的 completion() 保持原样 —— 两条路各自独立，流式失败时页面会降级回一次性请求。
    private void completionStream(String id, JSONObject data) throws Exception {
        String selected = data.getString("provider");
        BetaInvite invite = betaInvite;
        String key;
        synchronized (this) { key = keys.get(selected); }
        if (friendsBeta()) key = invite == null || !"deepseek".equals(selected) ? null : invite.token;
        if (key == null) { complete(id, 503, json("error", "请在设置中填写 API Key。")); return; }
        String endpoint = invite == null ? chatEndpoints.get(selected) : invite.origin + "/chat/completions";
        if (endpoint == null || !selected.equals(provider)) throw new Exception();
        JSONObject bodyJson = data.getJSONObject("body");
        bodyJson.put("stream", true);
        byte[] body = bodyJson.toString().getBytes(StandardCharsets.UTF_8);
        if (body.length > 2200000) throw new Exception();
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setInstanceFollowRedirects(false);
        if (!beginCompletion(id, connection)) return;
        try {
            connection.setConnectTimeout(10000);
            // 读超时给「流式空闲」用：两个事件之间的间隔，而不是整个请求的总时长。
            connection.setReadTimeout(30000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + key);
            connection.setRequestProperty("Accept", "text/event-stream");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) {
                complete(id, 502, json("upstreamStatus", code));
                return;
            }
            BufferedReader reader = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder block = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.isEmpty()) {
                    // SSE 以空行分隔事件：整块一起推，页面端的解析器按 SSE 语义还原。
                    if (block.length() > 0) { chunk(id, block.toString() + "\n\n"); block.setLength(0); }
                    continue;
                }
                block.append(line).append('\n');
            }
            if (block.length() > 0) chunk(id, block.toString() + "\n\n");
            complete(id, 200, json("streamed", true));
        } catch (Exception error) {
            complete(id, 502, json("error", "流式请求中断，请重试。"));
        } finally {
            connection.disconnect();
        }
    }

    // 取消：真的断开上游连接。断连后 worker 会走异常分支收尾，页面拿到失败结果。
    private boolean beginCompletion(String id, HttpURLConnection connection) {
        synchronized (activeCompletions) {
            if (activeCompletions.containsKey(id)) {
                activeCompletions.put(id, connection);
                return true;
            }
        }
        connection.disconnect();
        return false;
    }

    private void cancelCompletion(String id) {
        HttpURLConnection connection;
        synchronized (activeCompletions) { connection = activeCompletions.remove(id); }
        if (connection != null) {
            try { connection.disconnect(); } catch (Exception ignored) {}
        }
    }

    // 模型发现：拿上游 /models 的真实清单，失败时返回空数组（页面退回兜底清单）。
    private void models(String id, JSONObject data) throws Exception {
        String selected = data.optString("provider", provider);
        BetaInvite invite = betaInvite;
        String key;
        synchronized (this) { key = keys.get(selected); }
        if (friendsBeta()) key = invite == null || !"deepseek".equals(selected) ? null : invite.token;
        if (key == null) { complete(id, 200, json("models", new JSONArray())); return; }
        String endpoint = invite == null ? modelEndpoints.get(selected) : invite.origin + "/models";
        if (endpoint == null) throw new Exception();
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setInstanceFollowRedirects(false);
        try {
            if (!beginCompletion(id, connection)) return;
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(15000);
            connection.setRequestProperty("Authorization", "Bearer " + key);
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) { complete(id, 200, json("models", new JSONArray())); return; }
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                byte[] chunkBytes = new byte[8192];
                int count;
                while ((count = in.read(chunkBytes)) != -1) {
                    if (buffer.size() + count > 1000000) throw new Exception();
                    buffer.write(chunkBytes, 0, count);
                }
            }
            JSONObject payload = new JSONObject(new String(buffer.toByteArray(), StandardCharsets.UTF_8));
            JSONArray out = new JSONArray();
            JSONArray rows = payload.optJSONArray("data");
            if (rows != null) {
                for (int i = 0; i < rows.length() && i < 200; i++) {
                    JSONObject row = rows.optJSONObject(i);
                    String modelId = row == null ? "" : row.optString("id");
                    if (!modelId.isEmpty()) out.put(modelId);
                }
            }
            complete(id, 200, json("models", out));
        } catch (Exception error) {
            complete(id, 200, json("models", new JSONArray()));
        } finally {
            connection.disconnect();
        }
    }

    // 联网搜索/抓取：Key 留在原生侧，页面只拿到结果与状态码。
    private static final String WEB_SEARCH = "https://api.deepseek.com/v1/tools/search";
    private static final String WEB_FETCH = "https://api.deepseek.com/v1/tools/fetch";

    private void webSearch(String id, JSONObject data) throws Exception {
        String query = data.optString("query", "").trim();
        if (query.isEmpty() || query.length() > 128) {
            complete(id, 400, json("error", json("message", "搜索词无效。")));
            return;
        }
        JSONObject payload = new JSONObject();
        try {
            payload.put("query", query);
            payload.put("count", Math.max(1, Math.min(50, data.optInt("count", 10))));
            payload.put("need_content", data.optBoolean("need_content", false));
            String original = data.optString("ori_question", "").trim();
            if (!original.isEmpty()) payload.put("ori_question", original.length() > 128 ? original.substring(0, 128) : original);
        } catch (Exception ignored) {}
        webCall(id, payload, WEB_SEARCH);
    }

    private void webFetch(String id, JSONObject data) throws Exception {
        String url = data.optString("url", "").trim();
        if (url.isEmpty() || url.length() > 8192) {
            complete(id, 400, json("error", json("message", "网址无效。")));
            return;
        }
        if (!publicUrl(url)) {
            complete(id, 400, json("error", json("message", "不允许访问本机、内网或云元数据地址。")));
            return;
        }
        JSONObject payload = new JSONObject();
        try { payload.put("url", url); } catch (Exception ignored) {}
        webCall(id, payload, WEB_FETCH);
    }

    // 原生侧的地址安全校验：与页面里的规则一致，独立再拒一次。
    private boolean publicUrl(String raw) {
        String lower = raw.toLowerCase(java.util.Locale.US);
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
        String host = lower;
        int scheme = host.indexOf("://");
        if (scheme >= 0) host = host.substring(scheme + 3);
        int at = host.indexOf('@');
        if (at >= 0) return false;                       // 带凭据的 URL 一律拒绝
        int slash = host.indexOf('/');
        if (slash >= 0) host = host.substring(0, slash);
        int colon = host.lastIndexOf(':');
        if (colon > 0 && host.indexOf(']') < colon) host = host.substring(0, colon);
        if (host.startsWith("[")) host = host.substring(1, host.indexOf(']') < 0 ? host.length() : host.indexOf(']'));
        if (host.isEmpty()) return false;
        if (host.equals("localhost") || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
        if (host.equals("::1") || host.equals("::") || host.startsWith("127.") || host.startsWith("0.")) return false;
        if (host.startsWith("10.") || host.startsWith("192.168.")) return false;
        if (host.startsWith("169.254.") || host.equals("metadata.google.internal") || host.equals("metadata.goog")) return false;
        // 172.16.0.0/12 与 100.64.0.0/10（运营商级 NAT）也是内网段。
        if (host.matches("172\\.(1[6-9]|2[0-9]|3[01])\\..*")) return false;
        if (host.matches("100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\..*")) return false;
        // fc00::/7、fe80::/10 只对 IPv6 字面量判断：以前对所有主机名查 fc/fd 前缀，
        // 会把 fda.gov、fcbarcelona.com 这类公网域名一并拦掉。
        if (host.indexOf(':') >= 0 && (host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb")
            || host.startsWith("fc") || host.startsWith("fd"))) return false;
        return true;
    }

    private void webCall(String id, JSONObject payload, String endpoint) {
        String key;
        synchronized (this) { key = keys.get("deepseek"); }
        if (key == null) {
            complete(id, 503, json("error", json("message", "请在设置中填写 API Key。")));
            return;
        }
        byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
        if (body.length > 65536) {
            complete(id, 400, json("error", json("message", "请求过大。")));
            return;
        }
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(endpoint).openConnection();
            if (!beginCompletion(id, connection)) return;
        connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(15000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + key);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            int code = connection.getResponseCode();
            InputStream source = code >= 200 && code < 300 ? connection.getInputStream() : connection.getErrorStream();
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            if (source != null) {
                try (InputStream in = source) {
                    byte[] chunkBytes = new byte[8192];
                    int count;
                    while ((count = in.read(chunkBytes)) != -1) {
                        if (buffer.size() + count > 2000000) throw new Exception();
                        buffer.write(chunkBytes, 0, count);
                    }
                }
            }
            String text = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            JSONObject data;
            try { data = text.isEmpty() ? new JSONObject() : new JSONObject(text); }
            catch (Exception error) {
                complete(id, code >= 200 && code < 300 ? 502 : code, json("error", json("message", "上游返回无法解析。")));
                return;
            }
            // 上游状态码原样回传：401/403/429 等语义要保留，页面侧据此归一。
            complete(id, code, data);
        } catch (Exception error) {
            complete(id, 408, json("error", json("message", "联网请求超时。")));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void savePng(String id, JSONObject data) throws Exception {
        String url = data.getString("dataUrl");
        String name = data.getString("name").replaceAll("[^A-Za-z0-9_.-]", "_");
        if (!name.endsWith(".png") || name.length() > 100 ||
            !url.startsWith("data:image/png;base64,")) throw new Exception();
        byte[] png = Base64.decode(url.substring("data:image/png;base64,".length()), Base64.DEFAULT);
        byte[] signature = {(byte)137, 80, 78, 71, 13, 10, 26, 10};
        if (png.length < 24 || png.length > 12000000) throw new Exception();
        for (int i = 0; i < signature.length; i++) if (png[i] != signature[i]) throw new Exception();
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(png, 0, png.length, options);
        if (options.outWidth <= 0 || options.outHeight <= 0 ||
            (long) options.outWidth * options.outHeight > 20000000) throw new Exception();
        if (Build.VERSION.SDK_INT >= 29) {
            Uri uri = null;
            try {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Posa");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
                uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception();
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out == null) throw new Exception();
                    out.write(png);
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                if (getContentResolver().update(uri, done, null, null) != 1) throw new Exception();
                complete(id, 200, json("location", "gallery"));
            } catch (Exception error) {
                if (uri != null) getContentResolver().delete(uri, null, null);
                throw error;
            }
            return;
        }
        saveDocument(id, png, name, "image/png");
    }

    private void inspectRuntime(String id) throws Exception {
        JSONObject result=json("scope","Posa/runtime");
        result.put("androidSdk",Build.VERSION.SDK_INT);result.put("appVersion",getPackageManager().getPackageInfo(getPackageName(),0).versionName);
        result.put("packageName",getPackageName());
        if(Build.VERSION.SDK_INT>=26){android.content.pm.PackageInfo info=WebView.getCurrentWebViewPackage();if(info!=null)result.put("webViewVersion",info.versionName);}
        complete(id,200,result);
    }

    private void loadAiReportEndpoint() {
        try (InputStream stream = getAssets().open("ai-report-endpoint.txt")) {
            String value = new String(readReportBytes(stream, 2048), StandardCharsets.UTF_8).trim();
            java.net.URI uri = new java.net.URI(value);
            if ("https".equals(uri.getScheme()) && uri.getHost() != null && uri.getUserInfo() == null
                    && uri.getRawQuery() == null && uri.getRawFragment() == null) aiReportEndpoint = uri.toURL();
        } catch (Exception ignored) { }
    }

    private static byte[] readReportBytes(InputStream stream, int cap) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] chunk = new byte[1024];
        for (int count; (count = stream.read(chunk)) != -1;) {
            if (out.size() + count > cap) throw new IllegalArgumentException("Report data exceeds limit");
            out.write(chunk, 0, count);
        }
        return out.toByteArray();
    }

    private void submitAiReport(String requestId, JSONObject data) throws Exception {
        if (aiReportEndpoint == null) { complete(requestId, 503, json("error", "reporting_unavailable")); return; }
        String id = data.getString("id");
        String reason = data.getString("reason");
        String excerpt = data.getString("excerpt");
        String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        if (!id.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
                || !("offensive".equals(reason) || "unsafe".equals(reason) || "other".equals(reason))
                || excerpt.trim().isEmpty() || excerpt.codePointCount(0, excerpt.length()) > 1000) {
            complete(requestId, 400, json("error", "invalid_report")); return;
        }
        JSONObject report = json("id", id);
        report.put("reason", reason);
        report.put("excerpt", excerpt);
        report.put("version", version);
        byte[] body = report.toString().getBytes(StandardCharsets.UTF_8);
        HttpURLConnection connection = (HttpURLConnection) aiReportEndpoint.openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(10000);
            connection.setInstanceFollowRedirects(false);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream output = connection.getOutputStream()) { output.write(body); }
            int code = connection.getResponseCode();
            if (code >= 200 && code < 300) {
                try (InputStream input = connection.getInputStream()) {
                    JSONObject receipt = new JSONObject(new String(readReportBytes(input, 4096), StandardCharsets.UTF_8));
                    if (id.equals(receipt.optString("receipt"))) {
                        complete(requestId, 200, json("receipt", id)); return;
                    }
                }
            }
            complete(requestId, 502, json("error", "report_not_confirmed"));
        } finally { connection.disconnect(); }
    }

    private void saveFeedback(String id, JSONObject data) throws Exception {
        String name = data.getString("name").replaceAll("[^A-Za-z0-9_.-]", "_");
        String text = data.getString("text");
        if (!name.endsWith(".json") || name.length() > 100 || text.length() > 12000000) throw new Exception();
        JSONObject report = new JSONObject(text);
        if (!"posa.feedback/1".equals(report.optString("schema"))&&!"posa.reference-collection/1".equals(report.optString("schema"))) throw new Exception();
        saveDocument(id, text.getBytes(StandardCharsets.UTF_8), name, "application/json");
    }

    private void saveDocument(String id, byte[] bytes, String name, String mime) {
        runOnUiThread(() -> {
            if (pendingFile != null) {
                complete(id, 409, json("error", "请先完成上一次文件保存。"));
                return;
            }
            pendingFile = bytes;
            pendingId = id;
            try {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(mime);
                intent.putExtra(Intent.EXTRA_TITLE, name);
                startActivityForResult(intent, SAVE_IMAGE);
            } catch (Exception error) {
                pendingFile = null;
                pendingId = null;
                complete(id, 500, json("error", "无法打开系统保存窗口。"));
            }
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if(request==PICK_REFERENCES){
            ValueCallback<Uri[]> callback=fileCallback;fileCallback=null;if(callback==null)return;
            if(result!=RESULT_OK||data==null){callback.onReceiveValue(null);return;}
            java.util.ArrayList<Uri> uris=new java.util.ArrayList<>();
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++) {
                    Uri uri = data.getClipData().getItemAt(i).getUri();
                    if (isContentUri(uri)) uris.add(uri);
                }
            } else if (isContentUri(data.getData())) uris.add(data.getData());
            callback.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
            return;
        }
        if (request != SAVE_IMAGE || pendingId == null) return;
        String id = pendingId;
        byte[] bytes = pendingFile;
        pendingFile = null;
        pendingId = null;
        if (result != RESULT_OK || data == null || data.getData() == null) {
            complete(id, 409, json("error", "已取消保存。"));
            return;
        }
        Uri uri = data.getData();
        if (!isContentUri(uri)) {
            complete(id, 400, json("error", "系统未返回可写入的文件。"));
            return;
        }
        workers.execute(() -> finishDocumentExport(id, uri, bytes));
    }

    private static boolean isContentUri(Uri uri) {
        return uri != null && "content".equals(uri.getScheme());
    }

    private void finishDocumentExport(String id, Uri uri, byte[] bytes) {
        try (OutputStream out = getContentResolver().openOutputStream(uri)) {
            if (out == null) throw new java.io.IOException("Document provider did not open an output stream");
            out.write(bytes);
        } catch (Exception error) {
            // ACTION_CREATE_DOCUMENT supplies a new document. Some providers do not support deletion.
            try { android.provider.DocumentsContract.deleteDocument(getContentResolver(), uri); }
            catch (Exception ignored) {}
            complete(id, 500, json("error", "文件写入失败。"));
            return;
        }
        complete(id, 200, json("location", "files"));
    }

    @Override public void onBackPressed() {
        if (web == null) super.onBackPressed();
        else navigateBack();
    }

    @android.annotation.TargetApi(30)
    private boolean hideKeyboardIfVisible() {
        WindowInsets insets = getWindow().getDecorView().getRootWindowInsets();
        WindowInsetsController controller = getWindow().getInsetsController();
        if (insets == null || controller == null || !insets.isVisible(WindowInsets.Type.ime())) return false;
        controller.hide(WindowInsets.Type.ime());
        return true;
    }

    private void navigateBack() {
        if (isFinishing() || isDestroyed() || evaluatingBack) return;
        if (Build.VERSION.SDK_INT >= 30 && hideKeyboardIfVisible()) return;
        if (web == null) { finish(); return; }
        evaluatingBack = true;
        web.evaluateJavascript("typeof window.POSA_ANDROID_BACK === 'function' && window.POSA_ANDROID_BACK()", handled -> {
            evaluatingBack = false;
            if (isFinishing() || isDestroyed() || web == null || "true".equals(handled)) return;
            if (web.canGoBack()) web.goBack(); else finish();
        });
    }

    @Override protected void onDestroy() {
        if (unregisterBack != null) {
            unregisterBack.run();
            unregisterBack = null;
        }
        if(fileCallback!=null){fileCallback.onReceiveValue(null);fileCallback=null;}
        workers.shutdownNow();
        HttpURLConnection[] connections;
        synchronized (activeCompletions) {
            connections = activeCompletions.values().toArray(new HttpURLConnection[0]);
            activeCompletions.clear();
        }
        for (HttpURLConnection connection : connections) {
            if (connection != null) connection.disconnect();
        }
        audit.shutdownNow();
        synchronized (this) { keys.clear(); }
        if (web != null) {
            web.removeJavascriptInterface("FigureNative");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
