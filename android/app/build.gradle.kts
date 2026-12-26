plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// رقم الإصدار يزيد تلقائياً مع كل بناء في GitHub Actions (ليعمل التحديث التلقائي داخل التطبيق)
val runNumber = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()

android {
    namespace = "com.qanawati.world"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.qanawati.world"
        minSdk = 21          // يعمل على أجهزة TV Box القديمة (أندرويد 5 فما فوق)
        targetSdk = 35
        versionCode = runNumber
        versionName = "1.$runNumber"
        buildConfigField("String", "UPDATE_REPO", "\"aboaligis-hash/arabtv-channels\"")
    }

    // إن وُجد مفتاح خاص في أسرار GitHub يُستخدم، وإلا المفتاح الثابت المضمّن
    val ksFile = System.getenv("KEYSTORE_FILE")
    signingConfigs {
        // مفتاح ثابت داخل المشروع: يضمن نفس التوقيع في كل بناء فتُثبَّت التحديثات فوق النسخة السابقة
        getByName("debug") {
            storeFile = file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        create("release") {
            if (ksFile != null && file(ksFile).exists()) {
                storeFile = file(ksFile)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            } else {
                initWith(getByName("debug"))
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    buildFeatures { buildConfig = true }
    lint { abortOnError = false; checkReleaseBuilds = false }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    val media3 = "1.5.1"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-exoplayer-dash:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.media3:media3-session:$media3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-ktx:1.15.0")
}
