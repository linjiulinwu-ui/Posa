package com.posa.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.net.URI;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class BetaInvite {
    private static final String ALIAS = "posa.beta.invite";
    final String origin;
    final String token;

    private BetaInvite(String origin, String token) {
        this.origin = origin;
        this.token = token;
    }

    static BetaInvite parse(String text) throws Exception {
        URI uri = new URI(text);
        String path = uri.getRawPath();
        String token = uri.getRawFragment();
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null ||
            uri.getRawQuery() != null || (!path.isEmpty() && !"/".equals(path)) ||
            token == null || !token.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException();
        return new BetaInvite(new URI("https", null, uri.getHost(), uri.getPort(), null, null, null).toASCIIString(), token);
    }

    void verify() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(origin + "/models").openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(7000);
        connection.setReadTimeout(7000);
        connection.setRequestProperty("Authorization", "Bearer " + token);
        try {
            if (connection.getResponseCode() != 200) throw new IllegalArgumentException();
        } finally { connection.disconnect(); }
    }

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }

    static void save(Context context, BetaInvite invite) throws Exception {
        android.content.SharedPreferences.Editor editor = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE).edit();
        if (invite == null) editor.clear();
        else {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] encrypted = cipher.doFinal((invite.origin + "#" + invite.token).getBytes(StandardCharsets.UTF_8));
            editor.putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP));
            editor.putString("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP));
        }
        if (!editor.commit()) throw new IllegalStateException();
    }

    static BetaInvite load(Context context) {
        try {
            android.content.SharedPreferences prefs = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE);
            String saved = prefs.getString("ciphertext", null);
            if (saved == null) return null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            return parse(new String(cipher.doFinal(Base64.decode(saved, Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (Exception ignored) { return null; }
    }
}
