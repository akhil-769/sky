// Compiles the Android module's plain-Kotlin Signal core against the desktop
// build of Signal's library (same Java API, Linux/macOS natives) and runs JUnit.
plugins {
  kotlin("jvm") version "2.1.21"
}

repositories { mavenCentral() }

// Must stay on the same release line as android/build.gradle and the Node package.
val libsignal = "0.86.5"

dependencies {
  implementation("org.signal:libsignal-client:$libsignal")
  // Android ships org.json; the desktop needs it for SignalDispatch.
  implementation("org.json:json:20250107")
  testImplementation(kotlin("test"))
  testImplementation("org.junit.jupiter:junit-jupiter:5.11.4")
  testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

kotlin { jvmToolchain(21) }

sourceSets {
  main {
    kotlin.srcDir("../android/src/main/java/app/sky/signal")
  }
}

tasks.test {
  useJUnitPlatform()
  // Cross-implementation run: paths to the Node-made fixture and our reply.
  System.getenv("SKY_SIGNAL_FIXTURE")?.let { environment("SKY_SIGNAL_FIXTURE", it) }
  System.getenv("SKY_SIGNAL_REPLY")?.let { environment("SKY_SIGNAL_REPLY", it) }
  System.getenv("SKY_SIGNAL_BRIDGE")?.let { environment("SKY_SIGNAL_BRIDGE", it) }
  testLogging { events("passed", "failed", "skipped"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
