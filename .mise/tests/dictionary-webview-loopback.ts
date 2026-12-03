/**
 * Shared loopback address for the Windows WebView gate. The Node wrapper binds
 * it; the test hands it to the harness, and no probe path may receive a request.
 */
export const DICTIONARY_WEBVIEW_LOOPBACK = {
  host: "127.0.0.1",
  port: 39731,
  navigationPath: "/navigation-probe",
  subresourcePath: "/subresource-probe",
  resourceFramePath: "/resource-frame-probe",
  resourceTopPath: "/resource-top-probe",
  resourceImagePath: "/resource-image-probe",
  resourceMediaPath: "/resource-media-probe",
  selfCheckPath: "/listener-self-check",
  controlPath: "/listener-test-control",
} as const;

export const DICTIONARY_WEBVIEW_ORIGIN = `http://${DICTIONARY_WEBVIEW_LOOPBACK.host}:${DICTIONARY_WEBVIEW_LOOPBACK.port}`;
