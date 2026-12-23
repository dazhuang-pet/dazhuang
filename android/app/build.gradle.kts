import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 发布签名：优先读取环境变量（DAZHUANG_STORE_FILE / DAZHUANG_STORE_PASSWORD / DAZHUANG_KEY_ALIAS / DAZHUANG_KEY_PASSWORD）
// 也可把 keystore.properties 放在 android/ 目录（storeFile/storePassword/keyAlias/keyPassword）
val envStoreFile = System.getenv("DAZHUANG_STORE_FILE")
val envStorePassword = System.getenv("DAZHUANG_STORE_PASSWORD")
val envKeyAlias = System.getenv("DAZHUANG_KEY_ALIAS")
val envKeyPassword = System.getenv("DAZHUANG_KEY_PASSWORD")
val hasEnvSigning = !envStoreFile.isNullOrBlank() && !envStorePassword.isNullOrBlank()

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) keystorePropsFile.inputStream().use { load(it) }
}
val signingReady = hasEnvSigning || keystorePropsFile.exists()

android {
    namespace = "com.dazhuang.pet"
    compileSdk = 34

    defaultConfig {
        // 测试版仓库使用独立包名（与原作者正式版 com.dazhuang.pet 隔离），
        // 避免两仓签名证书不同或 versionCode 降级导致 Android 覆盖安装失败
        applicationId = "com.dazhuang.pet.beta"
        minSdk = 26
        targetSdk = 34
        versionCode = 20459
        versionName = "3.0.0-0-Dev.60"
    }

    signingConfigs {
        if (signingReady) {
            create("release") {
                if (hasEnvSigning) {
                    storeFile = rootProject.file(envStoreFile!!)
                    storePassword = envStorePassword
                    keyAlias = envKeyAlias ?: "dazhuang"
                    keyPassword = envKeyPassword ?: envStorePassword
                } else {
                    storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                    storePassword = keystoreProps.getProperty("storePassword")
                    keyAlias = keystoreProps.getProperty("keyAlias")
                    keyPassword = keystoreProps.getProperty("keyPassword")
                }
            }
        }
    }

    buildTypes {
        // debug 包也统一用固定发布签名：以前 debug 包用的是本机 ~/.android/debug.keystore，
        // 换机器/换构建环境就换签名，覆盖安装会报"应用签名不一致"
        debug {
            if (signingReady) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (signingReady) {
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
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
}
