# Keep DeliverPin JavaScript bridge & WorkManager workers intact under R8 minification
-keep class com.deliverpin.app.** { *; }
-keepattributes JavascriptInterface
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class androidx.work.** { *; }
