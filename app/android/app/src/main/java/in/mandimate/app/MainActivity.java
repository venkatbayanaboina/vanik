package in.mandimate.app;

import android.os.Bundle;
import android.webkit.WebSettings;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Android lets people set system text up to 200%; above ~130% the bill, pay bar and
        // tabs overlap. Follow the phone's setting, but no further than 130%.
        WebSettings settings = getBridge().getWebView().getSettings();
        float scale = getResources().getConfiguration().fontScale;
        settings.setTextZoom(Math.min(130, Math.round(scale * 100)));
    }
}
