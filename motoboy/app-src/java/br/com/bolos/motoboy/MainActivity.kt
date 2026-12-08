package br.com.bolos.motoboy

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/**
 * App do motoboy: WebView da mesma página /motoboy/ do site + ponte para o
 * serviço "online" (GPS em segundo plano e aviso de chamada da loja).
 */
class MainActivity : Activity() {

    private lateinit var prefs: android.content.SharedPreferences
    private var webView: WebView? = null

    private val trustHost: String
        get() = Uri.parse(prefs.getString(KEY_LINK, "") ?: "").host ?: ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("motoboy", MODE_PRIVATE)
        askPermissions()
        val saved = prefs.getString(KEY_LINK, "") ?: ""
        val fromIntent = intentUrl()
        if (saved.validLink()) {
            if (prefs.getBoolean(KEY_ONLINE, false) && hasPermissions()) startCourierService()
            openPage(if (fromIntent != null && fromIntent.sameStore(saved)) fromIntent else saved)
        } else if (fromIntent != null) {
            prefs.edit().putString(KEY_LINK, fromIntent).apply()
            openPage(fromIntent)
        } else {
            showConfig()
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        val url = validateLink(intent?.getStringExtra(EXTRA_URL)) ?: return
        val saved = prefs.getString(KEY_LINK, "") ?: ""
        when {
            !saved.validLink() -> {
                prefs.edit().putString(KEY_LINK, url).apply()
                openPage(url)
            }
            url.sameStore(saved) -> {
                val wv = webView
                if (wv != null) wv.loadUrl(url) else openPage(url)
            }
        }
    }

    override fun onBackPressed() {
        val wv = webView
        if (wv != null && wv.canGoBack()) {
            wv.goBack()
            return
        }
        super.onBackPressed()
    }

    // ---------------- tela de configuração ----------------

    private fun showConfig() {
        webView = null
        val scroll = ScrollView(this)
        scroll.setBackgroundColor(Color.WHITE)
        val box = LinearLayout(this)
        box.orientation = LinearLayout.VERTICAL
        box.setPadding(dp(22), dp(26), dp(22), dp(26))
        scroll.addView(box, ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        box.addView(text(24f, Color.rgb(36, 28, 22), "App do motoboy")
            .also { it.setPadding(0, 0, 0, dp(8)) })
        box.addView(text(15f, Color.rgb(90, 78, 66),
            "Peça ao dono da loja o seu link de entregador no WhatsApp. " +
                "Ele começa com https:// e tem /motoboy no endereço.")
            .also { it.setPadding(0, 0, 0, dp(16)) })

        val input = EditText(this)
        input.hint = "https://sualoja.com/motoboy/?m=..."
        input.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        input.setText(prefs.getString(KEY_LINK, "") ?: "")
        box.addView(input)

        val save = Button(this)
        save.text = "Salvar e abrir"
        save.setOnClickListener {
            val v = validateLink(input.text.toString())
            if (v == null) {
                toast("Link inválido. Ele precisa começar com https:// e ter /motoboy no endereço.")
            } else {
                prefs.edit().putString(KEY_LINK, v).apply()
                openPage(v)
            }
        }
        box.addView(save)

        val online = Button(this)
        online.text = "Ficar online agora"
        online.setOnClickListener {
            val saved = prefs.getString(KEY_LINK, "") ?: ""
            if (!saved.validLink()) {
                toast("Salve o link primeiro.")
                return@setOnClickListener
            }
            if (!hasPermissions()) {
                askPermissions()
                toast("Libere a localização e as notificações e toque de novo.")
                return@setOnClickListener
            }
            prefs.edit().putBoolean(KEY_ONLINE, true).apply()
            startCourierService()
            toast("Online — o GPS continua mesmo com a tela apagada.")
        }
        box.addView(online)

        val battery = Button(this)
        battery.text = "Liberar economia de bateria"
        battery.setOnClickListener { openBattery() }
        box.addView(battery)

        val note = text(13f, Color.rgb(120, 108, 96),
            "Com “Ficar online”, o GPS e os avisos continuam com a tela apagada. " +
                "Em “Liberar economia de bateria”, escolha “Sem restrições” para o Android " +
                "não desligar o app. Você pode ficar offline quando quiser pelo botão do app.")
        note.setPadding(0, dp(16), 0, 0)
        box.addView(note)

        setContentView(scroll)
    }

    // ---------------- WebView ----------------

    private fun openPage(url: String) {
        val wv = WebView(this)
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            setGeolocationEnabled(true)
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = userAgentString + " BolosMotoboy/" + BuildConfig.VERSION_NAME
        }
        wv.setBackgroundColor(Color.rgb(23, 17, 13))
        CookieManager.getInstance().setAcceptCookie(true)
        wv.addJavascriptInterface(Bridge(), "BolosApp")
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                val scheme = (u.scheme ?: "").lowercase()
                if ((scheme == "http" || scheme == "https") && u.host == trustHost &&
                    (u.path ?: "").startsWith("/motoboy")) return false
                openExternal(u)
                return true
            }
        }
        wv.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(
                origin: String,
                callback: GeolocationPermissions.Callback
            ) {
                callback.invoke(origin, Uri.parse(origin).host == trustHost, false)
            }
        }
        applySystemInsets(wv)
        val frame = FrameLayout(this)
        frame.setBackgroundColor(Color.rgb(23, 17, 13))
        frame.addView(wv, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(frame)
        webView = wv
        wv.loadUrl(url)
    }

    /** Com target 36 o Android força edge-to-edge; recua o conteúdo para baixo das barras. */
    private fun applySystemInsets(v: View) {
        if (Build.VERSION.SDK_INT >= 30) {
            v.setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars())
                view.setPadding(0, bars.top, 0, bars.bottom)
                insets
            }
        } else {
            @Suppress("DEPRECATION")
            v.setOnApplyWindowInsetsListener { view, insets ->
                view.setPadding(0, insets.systemWindowInsetTop, 0, insets.systemWindowInsetBottom)
                insets
            }
        }
    }

    // ---------------- ponte para a página ----------------

    inner class Bridge {
        @JavascriptInterface
        fun setOnline(on: Boolean): String {
            val ok = on && hasPermissions()
            prefs.edit().putBoolean(KEY_ONLINE, ok).apply()
            runOnUiThread {
                if (ok) {
                    startCourierService()
                } else {
                    stopService(Intent(this@MainActivity, CourierService::class.java))
                    if (on) toast("Libere a localização e as notificações para ficar online.")
                }
            }
            return if (ok) "1" else "0"
        }

        @JavascriptInterface
        fun isOnline(): String =
            if (prefs.getBoolean(KEY_ONLINE, false) && hasPermissions()) "1" else "0"

        @JavascriptInterface
        fun getVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun openSettings() {
            runOnUiThread { showConfig() }
        }

        @JavascriptInterface
        fun openBatterySettings() {
            runOnUiThread { openBattery() }
        }
    }

    // ---------------- auxiliares ----------------

    private fun intentUrl(): String? = validateLink(intent?.getStringExtra(EXTRA_URL))

    private fun validateLink(raw: String?): String? {
        val s = (raw ?: "").trim()
        if (s.isEmpty()) return null
        val u = Uri.parse(s)
        val scheme = (u.scheme ?: "").lowercase()
        if (scheme != "https" && scheme != "http") return null
        if (u.host.isNullOrEmpty()) return null
        if (!(u.path ?: "").startsWith("/motoboy")) return null
        return s
    }

    private fun String.validLink(): Boolean = validateLink(this) != null

    private fun String.sameStore(saved: String): Boolean =
        Uri.parse(this).host == Uri.parse(saved).host

    private fun askPermissions() {
        val need = ArrayList<String>()
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) !=
            PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.ACCESS_FINE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (need.isNotEmpty()) requestPermissions(need.toTypedArray(), 42)
    }

    private fun hasPermissions(): Boolean {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) !=
            PackageManager.PERMISSION_GRANTED) return false
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED) return false
        return true
    }

    private fun startCourierService() {
        val i = Intent(this, CourierService::class.java)
        try {
            startForegroundService(i)
        } catch (e: Exception) {
            toast("Não consegui ligar o modo online agora. Tente de novo.")
        }
    }

    private fun openBattery() {
        try {
            startActivity(Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:$packageName")))
        } catch (e: Exception) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (e2: Exception) {
                toast("Abra as configurações do Android → Bateria e escolha “Sem restrições” para o Motoboy.")
            }
        }
    }

    private fun openExternal(u: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, u))
        } catch (e: Exception) {
            toast("Este aparelho não tem app para abrir esse link.")
        }
    }

    private fun text(size: Float, color: Int, s: String): TextView = TextView(this).apply {
        textSize = size
        setTextColor(color)
        text = s
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    companion object {
        const val EXTRA_URL = "url"
        private const val KEY_LINK = "link"
        private const val KEY_ONLINE = "online"
    }
}
