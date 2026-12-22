// Compiles the Android module's JNI binding (SkyMlsNative.kt, unchanged) and runs it
// against a desktop build of the same Rust core: cargo build --release --features jni
// in native/sky-mls. Proves the JNI symbol, the string marshalling and the JSON API.
plugins {
  kotlin("jvm") version "2.1.21"
}

repositories { mavenCentral() }

dependencies {
  testImplementation(kotlin("test"))
  testImplementation("org.junit.jupiter:junit-jupiter:5.11.4")
  testImplementation("org.json:json:20250107")
  testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

kotlin { jvmToolchain(21) }

sourceSets {
  main {
    kotlin.srcDir("../android/src/main/java/expo/modules/skymls")
    kotlin.exclude("**/SkyMlsModule.kt") // the Expo wrapper needs Android
  }
}

val core = file("../../../native/sky-mls/target/release")

tasks.test {
  useJUnitPlatform()
  systemProperty("java.library.path", core.absolutePath)
  doFirst {
    if (!core.resolve("libsky_mls.so").exists() && !core.resolve("libsky_mls.dylib").exists()) {
      throw GradleException("Build the core first: (cd native/sky-mls && cargo build --release --features jni)")
    }
  }
  testLogging { events("passed", "failed", "skipped"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
