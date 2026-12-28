import java.net.URI
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Apply Google Services only when google-services.json has been downloaded from Firebase Console
// so builds never break before Firebase Android FCM config is supplied.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

// Release signing credentials are loaded strictly from untracked keystore.properties
// or CI environment variables — never hardcoded in source control.
val keystorePropertiesFile = rootProject.file("keystore.properties")
val keystoreProperties = Properties().apply {
    if (keystorePropertiesFile.exists()) {
        keystorePropertiesFile.inputStream().use { load(it) }
    }
}

val releaseStoreFile: String? = System.getenv("ANDROID_KEYSTORE_PATH")
    ?: keystoreProperties.getProperty("storeFile")
val releaseStorePassword: String? = System.getenv("ANDROID_KEYSTORE_PASSWORD")
    ?: keystoreProperties.getProperty("storePassword")
val releaseKeyAlias: String? = System.getenv("ANDROID_KEY_ALIAS")
    ?: keystoreProperties.getProperty("keyAlias")
val releaseKeyPassword: String? = System.getenv("ANDROID_KEY_PASSWORD")
    ?: keystoreProperties.getProperty("keyPassword")
val hasReleaseSigning = !releaseStoreFile.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyAlias.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank()

val rawAppLinkInput: String? = System.getenv("APP_LINK_HOST")
    ?: System.getenv("VITE_PUBLIC_APP_URL")
val configuredAppLinkHost: String? = rawAppLinkInput
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?.let { value ->
        try {
            val host = if (value.contains("://")) URI(value).host else value.substringBefore("/")
            host?.lowercase()?.takeIf { Regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$").matches(it) }
        } catch (_: Exception) {
            null
        }
    }

android {
    namespace = "com.deliverpin.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.deliverpin.app"
        minSdk = 24
        targetSdk = 35
        versionCode = (System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull()) ?: 1
        versionName = System.getenv("ANDROID_VERSION_NAME") ?: "3.0.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        if (configuredAppLinkHost != null) {
            manifestPlaceholders["appLinkHost"] = configuredAppLinkHost
        }
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        getByName("debug") {
            isDebuggable = true
            isMinifyEnabled = false
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        getByName("release") {
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

// Merge verified HTTPS App Links manifest overlay only when a real production host is configured
if (configuredAppLinkHost != null) {
    androidComponents {
        onVariants { variant ->
            variant.sources.manifests.addStaticManifestFile("src/appLinks/AndroidManifest.xml")
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.webkit:webkit:1.12.1")
    // Background silent synchronization scheduler respecting Android Doze & battery constraints
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    // Google Play Services location for offline-capable GPS hardware access
    implementation("com.google.android.gms:play-services-location:21.3.0")
    // Firebase Cloud Messaging for native Android push notifications (activated once google-services.json exists)
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging-ktx")

    // Note: Capacitor native bridge project is linked automatically when `npx cap sync android` runs.
    // implementation(project(":capacitor-android"))
    // implementation(project(":capacitor-cordova-android-plugins"))
}
