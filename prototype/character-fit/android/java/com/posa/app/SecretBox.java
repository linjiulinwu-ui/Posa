package com.posa.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 服务商 API Key 的加密存放。
 * 密钥由 Android Keystore 生成并保存在系统密钥库里（支持的设备上由硬件保护），不可导出；
 * SharedPreferences 里只存密文。格式：enc1:<IV base64>:<密文 base64>，AES-256-GCM。
 * 写法与 BetaInvite 的 key() 一致（同一套已在真机编译过的 API）。
 */
final class SecretBox {
    private static final String ALIAS = "posa.api.keys.v1";
    static final String PREFIX = "enc1:";

    private SecretBox() {}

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

    static boolean isSealed(String stored) { return stored != null && stored.startsWith(PREFIX); }

    static String seal(String plain) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = cipher.getIV();
        byte[] sealed = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return PREFIX + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP);
    }

    static String open(String stored) throws Exception {
        if (!isSealed(stored)) throw new IllegalArgumentException("not sealed");
        String body = stored.substring(PREFIX.length());
        int split = body.indexOf(':');
        if (split <= 0) throw new IllegalArgumentException("bad format");
        byte[] iv = Base64.decode(body.substring(0, split), Base64.NO_WRAP);
        byte[] data = Base64.decode(body.substring(split + 1), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
        return new String(cipher.doFinal(data), StandardCharsets.UTF_8);
    }
}
