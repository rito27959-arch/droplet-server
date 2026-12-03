package app.dropletmesh.relais

import android.Manifest
import android.content.ClipboardManager
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.net.URI

/**
 * L'unique écran du relais. L'activité lit l'état (permissions, réglages,
 * file, journal) et le confie à [EcranRelaisContenu], qui ne fait que dessiner.
 * Le récepteur et la tâche d'envoi écrivent dans les réglages ; l'écran
 * l'apprend aussitôt et s'anime.
 */
class EcranRelais : ComponentActivity() {
    private lateinit var r: Reglages
    private var etat by mutableStateOf<EtatEcran?>(null)

    private val ecoute = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> runOnUiThread { actualiser() } }

    private val demandeSms = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        r.noter(if (it) "Lecture des SMS autorisée" else "Lecture des SMS refusée")
        actualiser()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        r = Reglages(this)
        actualiser()
        setContent {
            ThemeRelais {
                etat?.let { EcranRelaisContenu(it, actions) }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        r.ecouter(ecoute)
        actualiser()
        TacheEnvoi.planifier(this)
    }

    override fun onPause() {
        r.oublierEcoute(ecoute)
        super.onPause()
    }

    private fun actualiser() {
        val j = r.journal()
        val maintenant = System.currentTimeMillis()
        etat = EtatEcran(
            smsOk = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED,
            batterieOk = getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(packageName) == true,
            appaire = r.appaire,
            serveur = try { URI(r.adresse).host ?: "" } catch (e: Exception) { "" },
            expediteurs = r.expediteurs.sorted(),
            enAttente = r.file().length(),
            transmisJour = r.transmisAujourdhui(maintenant),
            transmisTotal = r.transmis,
            dernierContact = r.dernierContact,
            journal = (0 until j.length()).map {
                val e = j.getJSONObject(it)
                val genre = try { Reglages.Genre.valueOf(e.optString("g", "SYSTEME")) } catch (x: IllegalArgumentException) { Reglages.Genre.SYSTEME }
                Evenement(e.getLong("t"), e.getString("m"), genre)
            },
            maintenant = maintenant,
        )
    }

    private val actions = Actions(
        autoriserSms = { demandeSms.launch(Manifest.permission.RECEIVE_SMS) },
        garderEveille = {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        },
        appairer = { code ->
            r.appairer(code) ?: run {
                r.noter("Relié au serveur")
                // Le serveur connaît les expéditeurs réglés : on les reprend.
                Thread {
                    val exp = Envoi.lireEtat(r.adresse)
                    if (!exp.isNullOrEmpty()) {
                        r.expediteurs = exp
                        r.noter("Expéditeurs repris du serveur : ${exp.sorted().joinToString(", ")}")
                    }
                }.start()
                actualiser()
                null
            }
        },
        lirePressePapiers = {
            getSystemService(ClipboardManager::class.java)?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()
        },
        ajouterExpediteur = { nom ->
            r.expediteurs = r.expediteurs + nom
            r.noter("Expéditeur ajouté : ${nom.trim().lowercase()}")
        },
        retirerExpediteur = { nom ->
            r.expediteurs = r.expediteurs - nom
            r.noter("Expéditeur retiré : $nom")
        },
        envoyerMaintenant = { Thread { TacheEnvoi.vider(this) }.start() },
        oublierServeur = {
            r.oublier()
            r.noter("Délié du serveur")
        },
    )
}
