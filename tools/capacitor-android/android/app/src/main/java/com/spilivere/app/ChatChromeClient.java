package com.spilivere.app;

import android.webkit.PermissionRequest;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

/** Only the bundled Chat origin can ask for microphone and camera capture. */
public class ChatChromeClient extends BridgeWebChromeClient {
    public ChatChromeClient(Bridge bridge) { super(bridge); }

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        if (!"https://spiloveure.org".equals(request.getOrigin().toString().replaceAll("/$", ""))) {
            request.deny();
            return;
        }
        for (String resource : request.getResources()) {
            boolean allowed = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)
                || PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource);
            if (!allowed) {
                request.deny();
                return;
            }
        }
        super.onPermissionRequest(request);
    }
}
