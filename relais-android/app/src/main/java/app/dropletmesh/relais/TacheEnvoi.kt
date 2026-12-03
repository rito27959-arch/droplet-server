package app.dropletmesh.relais

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import org.json.JSONArray

/**
 * Vide la file des SMS dès qu'Internet est disponible. Android la relance
 * seul, avec un délai croissant, tant qu'il reste quelque chose à envoyer :
 * une coupure de réseau ou un serveur en maintenance ne perd aucun SMS.
 */
class TacheEnvoi : JobService() {
    @Volatile private var arret = false

    override fun onStartJob(params: JobParameters): Boolean {
        arret = false
        Thread {
            val reste = vider(this) { arret }
            jobFinished(params, reste)
        }.start()
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        arret = true
        return true
    }

    companion object {
        private const val ID = 4207

        fun planifier(context: Context) {
            val js = context.getSystemService(JobScheduler::class.java) ?: return
            val info = JobInfo.Builder(ID, ComponentName(context, TacheEnvoi::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                .setPersisted(true)
                .build()
            js.schedule(info)
        }

        /** Une seule vidange à la fois, même si l'écran et Android la lancent ensemble. */
        private val VIDANGE = Any()

        /** Envoie tout ce qui peut l'être. Rend vrai s'il faut réessayer plus tard. */
        fun vider(context: Context, arrete: () -> Boolean = { false }): Boolean = synchronized(VIDANGE) {
            val r = Reglages(context)
            val file = r.file()
            val garde = JSONArray()
            var aReessayer = false
            for (i in 0 until file.length()) {
                val sms = file.getJSONObject(i)
                if (arrete()) { garde.put(sms); aReessayer = true; continue }
                when (val res = Envoi.envoyer(r, sms.getString("expediteur"), sms.getString("corps"), sms.getLong("recuLe"))) {
                    is Envoi.Resultat.Recu -> {
                        r.compterTransmis()
                        when (res.etat) {
                            "apparie" -> r.noter("Paiement reconnu, DC crédités" + (res.motif?.let { " ($it)" } ?: ""), Reglages.Genre.PAIEMENT)
                            "ignore" -> r.noter("Transmis, ce n’était pas un paiement entrant", Reglages.Genre.TRANSMIS)
                            "rejete" -> r.noter("Écarté par le serveur : ${res.motif}", Reglages.Genre.REFUS)
                            else -> r.noter("Transmis, à vérifier côté serveur : ${res.motif ?: res.etat}", Reglages.Genre.TRANSMIS)
                        }
                    }
                    is Envoi.Resultat.Refuse -> r.noter("Refusé définitivement : ${res.erreur}", Reglages.Genre.REFUS)
                    is Envoi.Resultat.Plus_tard -> {
                        sms.put("essais", sms.optInt("essais") + 1)
                        garde.put(sms)
                        aReessayer = true
                        r.noter("Envoi reporté : ${res.raison}", Reglages.Genre.REPORT)
                    }
                }
            }
            // Ce qui est arrivé pendant l'envoi s'ajoute à ce qu'on garde.
            synchronized(Reglages.VERROU) {
                val actuelle = r.file()
                for (i in file.length() until actuelle.length()) garde.put(actuelle.get(i))
                r.remplacerFile(garde)
            }
            aReessayer || garde.length() > 0
        }
    }
}
