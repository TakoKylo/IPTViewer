package app.iptviewer.tv

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.WebView
import android.widget.Toast

/** Shown instead of the app when the TV's WebView is too old for the interface: how to update it. */
class OldWebView : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        AlertDialog.Builder(this)
            .setTitle("Update Android System WebView")
            .setMessage("IPTViewer draws its screens with Android System WebView, and this TV's version (${installed?.versionName ?: "none"}) is too old for that. Update it in Google Play, then open IPTViewer again.")
            .setPositiveButton("Open Google Play") { _, _ -> openStore() }
            .setNegativeButton("Close", null)
            .setOnDismissListener { finish() }
            .show()
    }

    private fun openStore() {
        val name = installed?.packageName ?: "com.google.android.webview"
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$name")))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "Google Play is not available on this TV.", Toast.LENGTH_LONG).show()
        }
    }

    companion object {
        private const val OLDEST = 105 // app.css uses :has()
        private val installed get() = WebView.getCurrentWebViewPackage()
        private val version get() = installed?.versionName?.substringBefore('.')?.toIntOrNull()

        /** (A version that isn't a number is given a chance.) */
        val isTooOld get() = installed == null || version?.let { it < OLDEST } == true
    }
}
