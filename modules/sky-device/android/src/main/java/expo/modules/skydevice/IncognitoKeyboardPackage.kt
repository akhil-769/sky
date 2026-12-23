/*
 * Incognito keyboard (ADR-033). Every text field in SKY asks the keyboard not to learn
 * from what is typed (EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING): no personal
 * dictionary, no typing history, no suggestions trained on messages, PINs or recovery
 * keys. React Native's TextInput has no prop for it, so the flag is set natively on
 * whichever field gains focus, and the keyboard is told to read the field's options
 * again. Keyboards that ignore the flag can't be forced: it's a request, which Gboard
 * and the major keyboards honour (they also switch to their incognito look).
 */
package expo.modules.skydevice

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.view.View
import android.view.ViewTreeObserver
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import expo.modules.core.BasePackage
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class IncognitoKeyboardPackage : BasePackage() {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(IncognitoKeyboard())
}

internal class IncognitoKeyboard : ReactActivityLifecycleListener {
  private var listener: ViewTreeObserver.OnGlobalFocusChangeListener? = null

  override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
    val root = activity?.window?.decorView ?: return
    val l = ViewTreeObserver.OnGlobalFocusChangeListener { _, focused -> apply(focused) }
    root.viewTreeObserver.addOnGlobalFocusChangeListener(l)
    listener = l
  }

  override fun onDestroy(activity: Activity?) {
    val l = listener ?: return
    activity?.window?.decorView?.viewTreeObserver?.let { if (it.isAlive) it.removeOnGlobalFocusChangeListener(l) }
    listener = null
  }

  companion object {
    const val FLAG = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING

    /** The flag added to a field's options; returns whether anything changed. */
    fun withFlag(options: Int): Int = options or FLAG

    fun apply(view: View?) {
      val field = view as? EditText ?: return
      if (field.imeOptions and FLAG != 0) return
      field.imeOptions = withFlag(field.imeOptions)
      // The keyboard read the options when the field took focus: make it read them again.
      val imm = field.context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
      imm?.restartInput(field)
    }
  }
}
