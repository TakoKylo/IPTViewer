import org.gradle.process.ExecOperations
import java.util.Properties
import javax.inject.Inject

plugins {
    id("com.android.application")
}

// Both apps share one version number: package.json in the folder above.
val repo = rootProject.layout.projectDirectory.dir("..")
val appVersion = providers.fileContents(repo.file("package.json")).asText
    .map { Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(it)!!.groupValues[1] }.get()
val (major, minor, patch) = appVersion.split('.', '-', '+').map { it.toInt() }

// The key that signs releases stays outside the project (see scripts/build-tv.mjs). Android only installs
// an update over the app when both are signed with the same key.
val signing = providers.gradleProperty("signing").orNull?.let(::File)

android {
    namespace = "app.iptviewer.tv"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "app.iptviewer.tv"
        minSdk = 26
        targetSdk = 36
        versionCode = major * 10000 + minor * 100 + patch
        versionName = appVersion
    }
    signingConfigs {
        if (signing != null) {
            val key = Properties().apply { signing.inputStream().use(::load) }
            create("release") {
                storeFile = signing.resolveSibling(key.getProperty("storeFile")) // in the same folder
                storePassword = key.getProperty("storePassword")
                keyAlias = key.getProperty("keyAlias")
                keyPassword = key.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }
    buildFeatures {
        buildConfig = true
    }
    // Would add a list of the libraries that only Google Play can read, and make each build a different file.
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.media3:media3-exoplayer:1.11.2")
    implementation("androidx.media3:media3-exoplayer-hls:1.11.2")
    implementation("androidx.media3:media3-datasource-okhttp:1.11.2")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver3:5.5.1")
    testImplementation("org.json:json:20261213")
}

/** The interface and the server code: the PC app's own files plus the TV ones (tv/web/assets.mjs). */
abstract class WebAssets @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val from: ConfigurableFileCollection

    @get:Internal
    abstract val script: RegularFileProperty

    @get:OutputDirectory
    abstract val into: DirectoryProperty

    @TaskAction
    fun run() {
        into.get().asFile.deleteRecursively()
        exec.exec { commandLine("node", script.get().asFile.path, into.get().asFile.path) }
    }
}

val webAssets = tasks.register<WebAssets>("webAssets") {
    script.set(repo.file("tv/web/assets.mjs"))
    from.from(
        repo.dir("src/public"), repo.dir("src/lib"), repo.file("src/server.js"), repo.file("src/yt-preload.cjs"), repo.dir("tv/web"), repo.file("tv/sound/COPYING.LGPLv2.1"),
        repo.file("node_modules/hls.js/dist/hls.min.js"), repo.file("node_modules/mpegts.js/dist/mpegts.js"),
        repo.file("node_modules/hls.js/LICENSE"), repo.file("node_modules/mpegts.js/LICENSE"),
    )
}

androidComponents {
    onVariants { variant -> variant.sources.assets?.addGeneratedSourceDirectory(webAssets, WebAssets::into) }
}
