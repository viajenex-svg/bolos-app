package br.com.bolos.motoboy

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Serviço "online" do entregador: mantém o GPS enviando a posição dos pedidos
 * a caminho e consulta a loja a cada ~45 s para avisar de novas chamadas.
 * Roda como foreground service (notificação fixa), sobrevive à tela apagada.
 */
class CourierService : Service() {

    private val io = Executors.newSingleThreadExecutor()
    private val running = AtomicBoolean(true)
    private var wake: PowerManager.WakeLock? = null
    private var locMgr: LocationManager? = null
    private var base = ""
    private var token = ""
    private var lat: Double? = null
    private var lon: Double? = null
    private var acc: Float? = null
    private var heading: Float? = null
    private var speedKmh: Float? = null
    private var fixAt = 0L
    private var statuses: Map<String, Int> = emptyMap()
    @Volatile private var liveText = ""

    private val locListener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            lat = location.latitude
            lon = location.longitude
            if (location.hasAccuracy()) acc = location.accuracy
            if (location.hasBearing()) heading = location.bearing
            if (location.hasSpeed()) speedKmh = location.speed * 3.6f
            fixAt = System.currentTimeMillis()
        }
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {}
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    }

    override fun onCreate() {
        super.onCreate()
        createChannels()
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bolos:motoboy")
        wake?.setReferenceCounted(false)
        wake?.acquire(12 * 60 * 60 * 1000L)
        if (!startForegroundSafe(buildLive("Aguardando chamadas da loja"))) {
            stopSelf()
            return
        }
        readConfig()
        if (token.isEmpty()) {
            notifyDeadLink()
            stopSelf()
            return
        }
        locMgr = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        for (p in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            try {
                locMgr?.requestLocationUpdates(p, 3000L, 5f, locListener, Looper.getMainLooper())
            } catch (e: Exception) {
                // provedor indisponível neste aparelho — segue com o outro
            }
        }
        loop()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        running.set(false)
        io.shutdownNow()
        try { locMgr?.removeUpdates(locListener) } catch (e: Exception) {}
        try { wake?.let { if (it.isHeld) it.release() } } catch (e: Exception) {}
        super.onDestroy()
    }

    // ---------------- laços ----------------

    private fun loop() {
        io.execute {
            var tick = 0
            while (running.get()) {
                try {
                    if (tick % 9 == 0) pollOrders()   // ~45 s
                    sendLocation()                    // a cada ciclo (~5 s)
                } catch (e: Exception) {
                    // sem rede, servidor fora etc. — tenta de novo no próximo ciclo
                }
                try {
                    Thread.sleep(5000)
                } catch (e: InterruptedException) {
                    break
                }
                tick++
            }
        }
    }

    private fun pollOrders() {
        val text = getText("/api/courier/orders?m=" + enc(token)) ?: return
        val j = try { JSONObject(text) } catch (e: Exception) { return }
        if (!j.optBoolean("ok")) return
        val arr = j.optJSONArray("orders") ?: return
        val m = LinkedHashMap<String, Int>()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val num = o.optString("num")
            if (num.isEmpty()) continue
            val st = o.optInt("status", 1)
            m[num] = st
            val calls = o.optInt("courierCalls", 0)
            if (st < 4 && calls > 0) checkCall(num, calls, o)
        }
        statuses = m
        updateLive()
    }

    private fun sendLocation() {
        val la = lat ?: return
        val lo = lon ?: return
        if (System.currentTimeMillis() - fixAt > 90000) return
        val targets = statuses.filterValues { it == 3 }.keys
        for (num in targets) {
            val body = JSONObject()
            body.put("num", num)
            body.put("m", token)
            body.put("lat", la)
            body.put("lon", lo)
            acc?.let { body.put("acc", it) }
            heading?.let { body.put("heading", it) }
            speedKmh?.let { body.put("speed", it) }
            try { postJson("/api/motoboy/location", body) } catch (e: Exception) {}
        }
    }

    private fun checkCall(num: String, calls: Int, o: JSONObject) {
        val key = "calls_" + num
        val p = prefs()
        if (calls <= p.getInt(key, 0)) return
        p.edit().putInt(key, calls).apply()
        notifyCall(num, o)
    }

    /** "R$ 32,00" — sem depender do locale do aparelho. */
    private fun brl(v: Double): String =
        "R$ " + String.format(java.util.Locale.US, "%.2f", v).replace('.', ',')

    /** Endereço + valor, igual ao aviso push do app web. */
    private fun callText(o: JSONObject): String {
        val parts = ArrayList<String>()
        val sched = o.optString("scheduled").trim()
        if (sched.length >= 16) {
            parts.add("⏰ " + sched.substring(8, 10) + "/" + sched.substring(5, 7) +
                      " " + sched.substring(11, 16))
        }
        var addr = o.optString("addr").trim().replace(Regex("\\s+"), " ")
        if (addr.length > 90) addr = addr.substring(0, 87).trimEnd() + "…"
        if (addr.isNotEmpty()) parts.add(addr)
        val total = o.optDouble("total", 0.0)
        parts.add(when {
            o.optBoolean("paid") -> brl(total) + " já pago"
            o.optString("pay") == "cash" && o.optDouble("change", 0.0) > 0.0 ->
                brl(total) + " a receber · troco p/ " + brl(o.optDouble("cashReceived", 0.0))
            else -> brl(total) + " a receber"
        })
        return parts.joinToString(" · ")
    }

    // ---------------- HTTP ----------------

    private fun getText(path: String): String? {
        val c = URL(base + path).openConnection() as HttpURLConnection
        c.connectTimeout = 15000
        c.readTimeout = 20000
        c.requestMethod = "GET"
        val code = c.responseCode
        val stream = if (code in 200..299) c.inputStream else c.errorStream
        val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
        c.disconnect()
        if (code == 404 || code == 401) {
            notifyDeadLink()
            stopSelf()
            return null
        }
        return if (code in 200..299) text else null
    }

    private fun postJson(path: String, body: JSONObject) {
        val c = URL(base + path).openConnection() as HttpURLConnection
        c.connectTimeout = 15000
        c.readTimeout = 20000
        c.requestMethod = "POST"
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        OutputStreamWriter(c.outputStream, "UTF-8").use { it.write(body.toString()) }
        try { c.inputStream?.close() } catch (e: Exception) { c.errorStream?.close() }
        c.disconnect()
    }

    // ---------------- notificações ----------------

    private fun createChannels() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(CH_LIVE, "Online (GPS)", NotificationManager.IMPORTANCE_LOW))
        val calls = NotificationChannel(CH_CALLS, "Chamadas da loja", NotificationManager.IMPORTANCE_HIGH)
        calls.enableVibration(true)
        calls.vibrationPattern = longArrayOf(300, 120, 300, 120, 300)
        nm.createNotificationChannel(calls)
    }

    private fun startForegroundSafe(n: Notification): Boolean {
        return try {
            startForeground(NOTIF_LIVE, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            true
        } catch (e: Exception) {
            // permissão de localização revogada etc.
            false
        }
    }

    private fun buildLive(t: String): Notification {
        val pi = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CH_LIVE)
            .setContentTitle("Motoboy — online")
            .setContentText(t)
            .setSmallIcon(R.drawable.ic_stat_moto)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }

    private fun updateLive() {
        val n = statuses.values.count { it == 3 }
        val t = if (n > 0) "GPS ativo — $n entrega(s) a caminho"
        else "Online — aguardando chamadas da loja"
        if (t == liveText) return
        liveText = t
        try {
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .notify(NOTIF_LIVE, buildLive(t))
        } catch (e: Exception) {}
    }

    private fun notifyCall(num: String, o: JSONObject) {
        val url = base + "/motoboy/?o=" + enc(num) + "&m=" + enc(token)
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putExtra(MainActivity.EXTRA_URL, url)
        }
        val pi = PendingIntent.getActivity(this, num.hashCode(), i,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CH_CALLS)
            .setContentTitle("Nova entrega #$num 🛵")
            .setContentText(callText(o))
            .setStyle(Notification.BigTextStyle().bigText(callText(o)))
            .setSmallIcon(R.drawable.ic_stat_moto)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_CALL)
            .setContentIntent(pi)
            .setVibrate(longArrayOf(300, 120, 300, 120, 300))
            .build()
        try {
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .notify(num.hashCode(), n)
        } catch (e: Exception) {}
    }

    private fun notifyDeadLink() {
        prefs().edit().putBoolean("online", false).apply()
        val pi = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CH_CALLS)
            .setContentTitle("Link desativado")
            .setContentText("Abra o app do motoboy e cole um link novo da loja.")
            .setSmallIcon(R.drawable.ic_stat_moto)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        try {
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(99, n)
        } catch (e: Exception) {}
    }

    // ---------------- config ----------------

    private fun readConfig() {
        val link = prefs().getString("link", "") ?: ""
        val u = Uri.parse(link)
        val host = u.host ?: ""
        val scheme = u.scheme ?: ""
        base = if (host.isNotEmpty())
            "$scheme://$host" + (if (u.port > 0) ":" + u.port else "") else ""
        token = if (base.isEmpty()) "" else (u.getQueryParameter("m") ?: "")
    }

    private fun prefs() = getSharedPreferences("motoboy", Context.MODE_PRIVATE)

    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8")

    companion object {
        private const val CH_LIVE = "live"
        private const val CH_CALLS = "calls"
        private const val NOTIF_LIVE = 1
    }
}
