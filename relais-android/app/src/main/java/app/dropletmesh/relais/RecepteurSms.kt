package app.dropletmesh.relais

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

/**
 * Chaque SMS reçu passe ici. Seuls ceux des expéditeurs réglés (les noms
 * officiels de MTN et d'Orange) sont mis en file ; tous les autres sont
 * ignorés sur place et ne quittent jamais le téléphone.
 */
class RecepteurSms : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val r = Reglages(context)
        val autorises = r.expediteurs
        if (autorises.isEmpty()) return

        // Un SMS long arrive en plusieurs morceaux : on les recolle par expéditeur.
        val morceaux = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val parExpediteur = linkedMapOf<String, StringBuilder>()
        var quand = System.currentTimeMillis()
        for (m in morceaux) {
            val exp = m.displayOriginatingAddress ?: m.originatingAddress ?: continue
            parExpediteur.getOrPut(exp) { StringBuilder() }.append(m.messageBody ?: "")
            if (m.timestampMillis > 0) quand = m.timestampMillis
        }
        var ajoutes = 0
        for ((exp, corps) in parExpediteur) {
            if (exp.trim().lowercase() !in autorises) continue
            r.ajouter(exp, corps.toString(), quand)
            ajoutes++
        }
        if (ajoutes > 0) {
            r.noter("SMS de l’opérateur reçu, en route vers le serveur", Reglages.Genre.RECU)
            TacheEnvoi.planifier(context)
        }
    }
}

/** Après un redémarrage, on relance l'envoi de ce qui attendait. */
class RecepteurDemarrage : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) TacheEnvoi.planifier(context)
    }
}
