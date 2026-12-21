package com.examflow.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * ExamFlow 离线期末复习 APK 主入口：
 * - 通过内置 WebView 加载 assets/index.html（100% 离线可用，进度保存在 localStorage）
 * - 集成 Google ML Kit 中文离线 OCR 供「📷 拍题精准定位」使用（零 API Key、照片不上传云端）
 */
public class MainActivity extends AppCompatActivity {
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private Uri pendingCameraUri;
    private File pendingCameraFile;
    private TextRecognizer textRecognizer;

    private final ActivityResultLauncher<Intent> filePickerLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                if (filePathCallback == null) {
                    return;
                }
                Uri[] results = null;
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                    Uri dataUri = result.getData().getData();
                    if (dataUri != null) {
                        results = new Uri[]{dataUri};
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            });

    private final ActivityResultLauncher<Intent> ocrGalleryLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                    Uri uri = result.getData().getData();
                    if (uri != null) {
                        runOcrOnUri(uri, false);
                    }
                }
            });

    private final ActivityResultLauncher<Intent> ocrCameraLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                if (result.getResultCode() == Activity.RESULT_OK && pendingCameraUri != null) {
                    runOcrOnUri(pendingCameraUri, true);
                } else {
                    cleanupCameraFile();
                }
            });

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        textRecognizer = TextRecognition.getClient(
                new ChineseTextRecognizerOptions.Builder().build()
        );

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new OcrBridge(), "ExamFlowOCR");
        webView.addJavascriptInterface(new NativeBridge(), "ExamFlowNative");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                filePickerLauncher.launch(Intent.createChooser(intent, "选择备份或题库文件"));
                return true;
            }
        });

        webView.loadUrl("file:///android_asset/index.html");
    }

    private void showOcrSourceDialog() {
        runOnUiThread(() -> {
            String[] items = new String[]{"拍照识题（对着 PPT / 试卷）", "从相册选择题目图片"};
            new AlertDialog.Builder(this)
                    .setTitle("📷 拍题精准定位")
                    .setItems(items, (dialog, which) -> {
                        if (which == 0) {
                            launchCameraForOcr();
                        } else {
                            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                            intent.addCategory(Intent.CATEGORY_OPENABLE);
                            intent.setType("image/*");
                            ocrGalleryLauncher.launch(Intent.createChooser(intent, "选择题目图片"));
                        }
                    })
                    .setNegativeButton("取消", null)
                    .show();
        });
    }

    private void launchCameraForOcr() {
        try {
            File dir = new File(getCacheDir(), "ocr");
            if (!dir.exists()) {
                dir.mkdirs();
            }
            pendingCameraFile = new File(dir, "capture_" + System.currentTimeMillis() + ".jpg");
            pendingCameraUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    pendingCameraFile
            );
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, pendingCameraUri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            ocrCameraLauncher.launch(intent);
        } catch (Exception e) {
            emitOcrResult("", "无法打开相机：" + e.getMessage());
        }
    }

    private void runOcrOnUri(Uri uri, boolean isCameraTemp) {
        emitOcrStatus("正在离线识别图片中的题目...");
        try {
            InputImage image = InputImage.fromFilePath(this, uri);
            textRecognizer.process(image)
                    .addOnSuccessListener(visionText -> {
                        String text = visionText.getText() == null ? "" : visionText.getText().trim();
                        if (isCameraTemp) {
                            cleanupCameraFile();
                        }
                        if (text.isEmpty()) {
                            emitOcrResult("", "未识别到清晰文字，请尽量拍正并靠近题干重试");
                        } else {
                            emitOcrResult(text, "");
                        }
                    })
                    .addOnFailureListener(e -> {
                        if (isCameraTemp) {
                            cleanupCameraFile();
                        }
                        emitOcrResult("", "识别失败：" + e.getMessage());
                    });
        } catch (Exception e) {
            if (isCameraTemp) {
                cleanupCameraFile();
            }
            emitOcrResult("", "读取图片失败：" + e.getMessage());
        }
    }

    private void cleanupCameraFile() {
        if (pendingCameraFile != null && pendingCameraFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            pendingCameraFile.delete();
        }
        pendingCameraFile = null;
        pendingCameraUri = null;
    }

    private void emitOcrStatus(String msg) {
        runOnUiThread(() -> {
            String js = "window.__onPhotoSearchStatus && window.__onPhotoSearchStatus("
                    + JSONObject.quote(msg) + ");";
            webView.evaluateJavascript(js, null);
        });
    }

    private void emitOcrResult(String text, String error) {
        runOnUiThread(() -> {
            try {
                JSONObject obj = new JSONObject();
                obj.put("text", text == null ? "" : text);
                obj.put("error", error == null ? "" : error);
                String js = "window.__onPhotoSearchResult && window.__onPhotoSearchResult(" + obj + ");";
                webView.evaluateJavascript(js, null);
            } catch (Exception ignored) {
                // ignore JSON formatting errors
            }
        });
    }

    private class OcrBridge {
        @JavascriptInterface
        public void openPhotoSearch() {
            showOcrSourceDialog();
        }
    }

    private class NativeBridge {
        @JavascriptInterface
        public void shareBackupJson(String filename, String jsonText) {
            runOnUiThread(() -> {
                try {
                    String safeName = (filename == null || filename.trim().isEmpty())
                            ? "examflow-backup.json"
                            : filename.replaceAll("[^a-zA-Z0-9._-]", "_");
                    File dir = new File(getCacheDir(), "backups");
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write((jsonText == null ? "{}" : jsonText).getBytes(StandardCharsets.UTF_8));
                    }
                    Uri uri = FileProvider.getUriForFile(
                            MainActivity.this,
                            getPackageName() + ".fileprovider",
                            outFile
                    );
                    Intent shareIntent = new Intent(Intent.ACTION_SEND);
                    shareIntent.setType("application/json");
                    shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
                    shareIntent.putExtra(Intent.EXTRA_SUBJECT, safeName);
                    shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(shareIntent, "保存或分享进度备份"));
                } catch (Exception e) {
                    emitOcrStatus("导出备份失败：" + e.getMessage());
                }
            });
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (textRecognizer != null) {
            textRecognizer.close();
        }
        cleanupCameraFile();
    }
}
