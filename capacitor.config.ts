/**
 * Android packaging metadata for DeliverPin.
 * Production builds bundle compiled `dist/` assets directly into the APK
 * (`android/app/src/main/assets/public`) served offline via AndroidX WebViewAssetLoader.
 * Never point `server.url` to a remote host for release builds.
 */
const config = {
  appId: 'com.deliverpin.app',
  appName: 'DeliverPin',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    backgroundColor: '#0A1C3F',
  },
};

export default config;
