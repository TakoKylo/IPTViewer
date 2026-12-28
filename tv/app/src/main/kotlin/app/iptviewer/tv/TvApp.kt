package app.iptviewer.tv

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import app.iptviewer.tv.adblock.Blocker
import app.iptviewer.tv.server.Api
import app.iptviewer.tv.server.Tv
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException

class TvApp : Application() {
    /** The local server lives as long as the app does, not just while its window is open. */
    val api by lazy { Api(AndroidTv(this), File(filesDir, "data")) }
    val blocker by lazy { Blocker(File(filesDir, "filters"), api.upstream.media) }
}

val Context.app get() = applicationContext as TvApp

private class AndroidTv(private val context: Context) : Tv {
    private val installed = context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime

    override val version = BuildConfig.VERSION_NAME
    override val build = "$version-$installed"

    override fun asset(path: String) = try {
        context.assets.open("web/$path").use { it.readBytes() }
    } catch (_: FileNotFoundException) {
        null
    }

    override fun info(): JSONObject = JSONObject()
        .put("device", Settings.deviceName(context))
        .put("pip", context.packageManager.hasSystemFeature("android.software.picture_in_picture"))
        .put("mic", context.packageManager.hasSystemFeature("android.hardware.microphone"))

    override val hasVlc
        get() = try {
            context.packageManager.getPackageInfo(VLC, 0)
            true
        } catch (_: android.content.pm.PackageManager.NameNotFoundException) {
            false
        }

    override fun openInVlc(url: String, userAgent: String, title: String) {
        context.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setComponent(ComponentName(VLC, "$VLC.gui.video.VideoPlayerActivity"))
                .setDataAndType(Uri.parse(url), "video/*")
                .putExtra("title", title)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    private companion object {
        const val VLC = "org.videolan.vlc"
    }
}

object Settings {
    /** The name the owner gave the TV ("Living room TV"), else its model. */
    fun deviceName(context: Context): String =
        android.provider.Settings.Global.getString(context.contentResolver, "device_name")?.takeIf { it.isNotBlank() } ?: Build.MODEL
}
