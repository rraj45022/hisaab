package app.hisaab;

import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.widget.EditText;
import android.widget.TextView;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.util.Collections;
import java.util.Map;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = {26, 34})
public class MainActivityTest {
    private MainActivity app = Robolectric.buildActivity(MainActivity.class).setup().get();

    private WebView web() {
        ViewGroup content = app.findViewById(android.R.id.content);
        View child = ((ViewGroup) content.getChildAt(0)).getChildAt(0);
        return child instanceof WebView ? (WebView) child : null;
    }
    private void connect(String address) {
        ((EditText) app.findViewById(R.id.address)).setText(address);
        app.findViewById(R.id.open).performClick();
    }
    private static WebResourceRequest to(String url) {
        return new WebResourceRequest() {
            public Uri getUrl() { return Uri.parse(url); }
            public boolean isForMainFrame() { return true; }
            public boolean isRedirect() { return false; }
            public boolean hasGesture() { return true; }
            public String getMethod() { return "GET"; }
            public Map<String, String> getRequestHeaders() { return Collections.emptyMap(); }
        };
    }

    @Test public void opensAnInviteLinkAndRemembersTheServer() {
        connect(" https://Hisaab.me.workers.dev/#invite=abc ");
        assertEquals("https://hisaab.me.workers.dev/#invite=abc", shadowOf(web()).getLastLoadedUrl());
        assertNotNull(shadowOf(web()).getJavascriptInterface("HisaabAndroid"));
        app = Robolectric.buildActivity(MainActivity.class).setup().get();
        assertEquals("https://hisaab.me.workers.dev/", shadowOf(web()).getLastLoadedUrl());
    }

    @Test public void refusesInsecureOrInvalidAddresses() {
        for (String bad : new String[]{"", "http://hisaab.example.com", "javascript:alert(1)", "hello", "file:///etc/hosts"}) {
            connect(bad);
            assertNull(bad, web());
            assertTrue(((TextView) app.findViewById(R.id.message)).getText().toString().contains("not a valid"));
        }
    }

    @Test public void keepsOtherSitesOutOfTheApp() {
        connect("hisaab.me.workers.dev");
        var client = shadowOf(web()).getWebViewClient();
        assertFalse(client.shouldOverrideUrlLoading(web(), to("https://hisaab.me.workers.dev/#g=1")));
        for (String other : new String[]{"https://evil.example/", "http://hisaab.me.workers.dev/", "https://hisaab.me.workers.dev.evil.example/", "intent://x"}) {
            assertTrue(other, client.shouldOverrideUrlLoading(web(), to(other)));
        }
        assertEquals(Intent.ACTION_VIEW, shadowOf(app).getNextStartedActivity().getAction());
    }

    @Test public void opensWhatsAppAndEmailOutsideTheApp() {
        connect("hisaab.me.workers.dev");
        var client = shadowOf(web()).getWebViewClient();
        assertTrue(client.shouldOverrideUrlLoading(web(), to("https://wa.me/919876543210?text=Hi")));
        assertEquals("https://wa.me/919876543210?text=Hi", shadowOf(app).getNextStartedActivity().getDataString());
        assertTrue(client.shouldOverrideUrlLoading(web(), to("mailto:a@b.com?subject=Hi&body=Bill")));
        Intent mail = shadowOf(app).getNextStartedActivity();
        assertEquals(Intent.ACTION_SENDTO, mail.getAction());
        assertEquals("mailto:a@b.com?subject=Hi&body=Bill", mail.getDataString());
    }

    @Test public void letsThePersonChooseAUpiApp() {
        connect("hisaab.me.workers.dev");
        var client = shadowOf(web()).getWebViewClient();
        String link = "upi://pay?pa=amit@okaxis&pn=Amit&am=161.33&cu=INR&tn=Hisaab";
        assertTrue(client.shouldOverrideUrlLoading(web(), to(link)));
        Intent chooser = shadowOf(app).getNextStartedActivity();
        assertEquals(Intent.ACTION_CHOOSER, chooser.getAction());
        Intent pay = chooser.getParcelableExtra(Intent.EXTRA_INTENT);
        assertEquals(link, pay.getDataString());
        assertTrue(client.shouldOverrideUrlLoading(web(), to("upi://mandate?pa=x@y")));
        assertNull(shadowOf(app).getNextStartedActivity());
    }

    @Test public void readsOnlyThePickedContact() throws Exception {
        connect("hisaab.me.workers.dev");
        Object bridge = shadowOf(web()).getJavascriptInterface("HisaabAndroid");
        var pick = bridge.getClass().getDeclaredMethod("pickContact");
        pick.setAccessible(true);
        pick.invoke(bridge);
        shadowOf(android.os.Looper.getMainLooper()).idle();
        Intent asked = shadowOf(app).getNextStartedActivity();
        assertEquals(Intent.ACTION_PICK, asked.getAction());
        Uri chosen = Uri.parse("content://com.android.contacts/data/7");
        var row = new org.robolectric.fakes.RoboCursor();
        row.setColumnNames(java.util.List.of("display_name", "data1"));
        row.setResults(new Object[][]{{"Ramesh \"Bhai\"", "098765 43210"}});
        shadowOf(app.getContentResolver()).setCursor(chosen, row);
        shadowOf(app).receiveResult(asked, android.app.Activity.RESULT_OK, new Intent().setData(chosen));
        assertTrue(shadowOf(web()).getLastEvaluatedJavascript().endsWith("(\"Ramesh \\\"Bhai\\\"\",\"098765 43210\")"));
        pick.invoke(bridge);
        shadowOf(android.os.Looper.getMainLooper()).idle();
        shadowOf(app).receiveResult(shadowOf(app).getNextStartedActivity(), android.app.Activity.RESULT_CANCELED, null);
        assertTrue(shadowOf(web()).getLastEvaluatedJavascript().endsWith("(\"\",\"\")"));
    }

    @Test public void offersToRetryWhenOffline() {
        connect("hisaab.me.workers.dev");
        shadowOf(web()).getWebViewClient().onReceivedError(web(), to("https://hisaab.me.workers.dev/"), null);
        shadowOf(android.os.Looper.getMainLooper()).idle();
        assertNull(web());
        assertEquals("https://hisaab.me.workers.dev", ((EditText) app.findViewById(R.id.address)).getText().toString());
    }

    @Test public void voiceReportsWhenThePhoneHasNoRecogniser() throws Exception {
        connect("hisaab.me.workers.dev");
        Object bridge = shadowOf(web()).getJavascriptInterface("HisaabAndroid");
        var start = bridge.getClass().getDeclaredMethod("startSpeech");
        start.setAccessible(true);
        start.invoke(bridge);
        shadowOf(android.os.Looper.getMainLooper()).idle();
        assertTrue(shadowOf(web()).getLastEvaluatedJavascript().contains("\"error\",\"unavailable\""));
    }

    @Test public void updateDownloadsFromTheSameServerOnly() throws Exception {
        connect("hisaab.me.workers.dev");
        Object bridge = shadowOf(web()).getJavascriptInterface("HisaabAndroid");
        var update = bridge.getClass().getDeclaredMethod("update");
        update.setAccessible(true);
        update.invoke(bridge);
        shadowOf(android.os.Looper.getMainLooper()).idle();
        Intent sent = shadowOf(app).getNextStartedActivity();
        assertEquals(Intent.ACTION_VIEW, sent.getAction());
        assertEquals("https://hisaab.me.workers.dev/hisaab.apk", sent.getDataString());
    }

    @Test public void backLeavesTheConnectScreen() {
        app.onBackPressed();
        assertTrue(app.isFinishing());
    }
}
