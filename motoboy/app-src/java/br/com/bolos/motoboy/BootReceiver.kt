package br.com.bolos.motoboy

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * Depois de reiniciar o celular, volta ao modo online se ele estava ligado.
 * No Android 14+ o sistema não deixa um serviço de localização nascer do boot,
 * então avisamos para abrir o app com um toque.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val prefs = context.getSharedPreferences("motoboy", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("online", false)) return
        val link = prefs.getString("link", "") ?: ""
        if (link.isEmpty()) return

        if (Build.VERSION.SDK_INT >= 34) {
            val pi = PendingIntent.getActivity(context, 0,
                Intent(context, MainActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(
                NotificationChannel("boot", "Reconectar", NotificationManager.IMPORTANCE_HIGH))
            val n = Notification.Builder(context, "boot")
                .setContentTitle("Toque para ficar online")
                .setContentText("O celular reiniciou. Abra o app do motoboy para o GPS voltar.")
                .setSmallIcon(R.drawable.ic_stat_moto)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            try { nm.notify(99, n) } catch (e: Exception) {}
        } else {
            val i = Intent(context, CourierService::class.java)
            try { context.startForegroundService(i) } catch (e: Exception) {}
        }
    }
}
