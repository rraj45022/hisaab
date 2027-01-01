package app.hisaab;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.provider.ContactsContract.CommonDataKinds.Phone;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/** Shows the Hisaab web app and gives it Android's speech recognition, sharing and clipboard. */
public class MainActivity extends Activity {
    private static final int MIC_REQUEST = 1;
    private static final int CONTACT_REQUEST = 2;

    private FrameLayout root;
    private WebView web;
    private SpeechRecognizer speech;
    /** The one address this app talks to, for example https://hisaab.name.workers.dev */
    private String server;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.cover));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(root);

        server = getPreferences(MODE_PRIVATE).getString("server", BuildConfig.SERVER);
        if (server.isEmpty()) showConnect(null); else open(server + "/");
    }

    // ---------- choosing the server ----------

    private void showConnect(String problem) {
        closeWeb();
        root.removeAllViews();
        View view = getLayoutInflater().inflate(R.layout.connect, root, false);
        TextView message = view.findViewById(R.id.message);
        EditText address = view.findViewById(R.id.address);
        if (problem != null) message.setText(problem);
        address.setText(server);
        View.OnClickListener go = v -> {
            Uri link = parse(address.getText().toString());
            if (link == null) {
                message.setText("That is not a valid address. It should start with https://");
                return;
            }
            server = originOf(link);
            getPreferences(MODE_PRIVATE).edit().putString("server", server).apply();
            // The part after # carries the invite, so pass it on.
            open(server + "/" + (link.getEncodedFragment() == null ? "" : "#" + link.getEncodedFragment()));
        };
        view.findViewById(R.id.open).setOnClickListener(go);
        address.setOnEditorActionListener((v, id, event) -> { go.onClick(v); return true; });
        root.addView(view);
    }

    private static Uri parse(String typed) {
        String s = typed.trim();
        if (!s.contains("://")) s = "https://" + s;
        Uri uri = Uri.parse(s);
        String host = uri.getHost();
        return "https".equalsIgnoreCase(uri.getScheme()) && host != null && host.matches("[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+") ? uri : null;
    }

    private static String originOf(Uri uri) {
        return "https://" + uri.getHost().toLowerCase(Locale.ROOT) + (uri.getPort() > 0 && uri.getPort() != 443 ? ":" + uri.getPort() : "");
    }

    // ---------- the web app ----------

    private void open(String url) {
        closeWeb();
        root.removeAllViews();
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.addJavascriptInterface(new Bridge(), "HisaabAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme()) && uri.getHost() != null && originOf(uri).equals(server)) return false;
                // Other sites never load in here, where they could reach the bridge.
                if ("https".equals(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (ActivityNotFoundException ignored) { }
                }
                // Email drafts from "Send by WhatsApp or email".
                if ("mailto".equals(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_SENDTO, uri)); } catch (ActivityNotFoundException ignored) { }
                }
                // "Pay by UPI": let the person choose among their UPI apps every time.
                if ("upi".equals(uri.getScheme()) && "pay".equals(uri.getHost())) {
                    startActivity(Intent.createChooser(new Intent(Intent.ACTION_VIEW, uri), "Pay with"));
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) root.post(() -> showConnect("Cannot reach Hisaab. Check your internet connection and the address, then try again."));
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                root.post(() -> showConnect("The connection to this address is not secure, so it was blocked."));
            }
        });
        root.addView(web);
        web.loadUrl(url);
    }

    private void closeWeb() {
        stopListening();
        if (web == null) return;
        root.removeView(web);
        web.destroy();
        web = null;
    }

    @Override
    public void onBackPressed() {
        if (web == null) { finish(); return; }
        web.evaluateJavascript("!!(window.hisaabBack && window.hisaabBack())", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onStop() {
        super.onStop();
        stopListening();
    }

    @Override
    protected void onDestroy() {
        closeWeb();
        super.onDestroy();
    }

    // ---------- voice ----------

    private void tell(String type, String value) {
        if (web != null) web.evaluateJavascript("window.hisaabSpeech && window.hisaabSpeech(" + JSONObject.quote(type) + "," + JSONObject.quote(value) + ")", null);
    }

    private void startListening() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { tell("error", "unavailable"); return; }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC_REQUEST);
            return;
        }
        stopListening();
        speech = SpeechRecognizer.createSpeechRecognizer(this);
        speech.setRecognitionListener(new RecognitionListener() {
            private String best(Bundle b) {
                ArrayList<String> r = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                return r == null || r.isEmpty() ? "" : r.get(0);
            }
            @Override public void onPartialResults(Bundle b) { if (!best(b).isEmpty()) tell("partial", best(b)); }
            @Override public void onResults(Bundle b) { tell("final", best(b)); stopListening(); }
            @Override public void onError(int code) { tell("error", describe(code)); stopListening(); }
            @Override public void onReadyForSpeech(Bundle b) { }
            @Override public void onBeginningOfSpeech() { }
            @Override public void onRmsChanged(float v) { }
            @Override public void onBufferReceived(byte[] b) { }
            @Override public void onEndOfSpeech() { }
            @Override public void onEvent(int t, Bundle b) { }
        });
        speech.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                // A request to sit through pauses. Some phones ignore it, so the web page also restarts us.
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 5000L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 5000L));
    }

    private static String describe(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
                return "network";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "denied";
            case 12: // ERROR_LANGUAGE_NOT_SUPPORTED, added in Android 12
            case 13: // ERROR_LANGUAGE_UNAVAILABLE, added in Android 12
                return "unavailable";
            default:
                return "silent";
        }
    }

    private void stopListening() {
        if (speech == null) return;
        speech.destroy();
        speech = null;
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request != MIC_REQUEST) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) startListening();
        else tell("error", "denied");
    }

    // ---------- contacts ----------

    /** Android's picker lets us read the one contact chosen, so no contacts permission is needed. */
    private void pickContact() {
        try {
            startActivityForResult(new Intent(Intent.ACTION_PICK, Phone.CONTENT_URI), CONTACT_REQUEST);
        } catch (ActivityNotFoundException e) {
            tellContact("", "");
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != CONTACT_REQUEST) return;
        String name = "", phone = "";
        if (result == RESULT_OK && data != null && data.getData() != null) {
            try (Cursor c = getContentResolver().query(data.getData(), new String[]{Phone.DISPLAY_NAME, Phone.NUMBER}, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    name = c.getString(0) == null ? "" : c.getString(0);
                    phone = c.getString(1) == null ? "" : c.getString(1);
                }
            } catch (SecurityException ignored) { }
        }
        tellContact(name, phone);
    }

    private void tellContact(String name, String phone) {
        if (web != null) web.evaluateJavascript("window.hisaabContact && window.hisaabContact(" + JSONObject.quote(name) + "," + JSONObject.quote(phone) + ")", null);
    }

    /** Everything the web page is allowed to ask of the phone. */
    private class Bridge {
        @JavascriptInterface public void startSpeech() { runOnUiThread(MainActivity.this::startListening); }
        @JavascriptInterface public void stopSpeech() { runOnUiThread(MainActivity.this::stopListening); }

        @JavascriptInterface public void pickContact() { runOnUiThread(MainActivity.this::pickContact); }

        @JavascriptInterface public int version() { return BuildConfig.VERSION_CODE; }

        /** Downloads the newest APK with the phone's browser, which then offers to install it. */
        @JavascriptInterface public void update() {
            runOnUiThread(() -> {
                try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(server + "/hisaab.apk"))); } catch (ActivityNotFoundException ignored) { }
            });
        }

        @JavascriptInterface public void copy(String text) {
            runOnUiThread(() -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Hisaab", text)));
        }

        @JavascriptInterface public void share(String text) {
            runOnUiThread(() -> startActivity(Intent.createChooser(
                    new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null)));
        }
    }
}
