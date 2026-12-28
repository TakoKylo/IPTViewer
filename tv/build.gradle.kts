plugins {
    id("com.android.application") version "9.5.3" apply false
}

// Build files go outside the project folder, which may be synced (OneDrive): thousands of small files
// that change on every build. -PbuildRoot=<folder> picks another place.
val buildRoot = providers.gradleProperty("buildRoot")
    .orElse(providers.environmentVariable("LOCALAPPDATA").map { "$it/IPTViewer-tv-build" })
if (buildRoot.isPresent) {
    layout.buildDirectory.set(File(buildRoot.get(), "root"))
    subprojects { layout.buildDirectory.set(File(buildRoot.get(), name)) }
}
