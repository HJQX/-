plugins {
    id("com.android.application")
}

android {
    namespace = "com.examflow.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.examflow.app"
        minSdk = 24
        targetSdk = 34
        versionCode = 6
        versionName = "1.4.0"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation(platform("org.jetbrains.kotlin:kotlin-bom:1.8.22"))
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
}
