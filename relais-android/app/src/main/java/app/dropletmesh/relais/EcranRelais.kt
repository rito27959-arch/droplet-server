package app.dropletmesh.relais

import android.Manifest
import android.app.Activity
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.Date

/**
 * L'unique écran du relais : état, appairage, expéditeurs, journal.
 * Construit en code, sans bibliothèque : l'app reste minuscule et n'a rien
 * à mettre à jour.
 */
class EcranRelais : Activity() {
    private lateinit var r: Reglages
    private lateinit var racine: LinearLayout
    private val bleu = Color.parseColor("#007AFF")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        r = Reglages(this)
        racine = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(28), dp(20), dp(28)) }
        setContentView(ScrollView(this).apply { addView(racine) })
    }

    override fun onResume() {
        super.onResume()
        dessiner()
        TacheEnvoi.planifier(this)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun texte(t: String, taille: Float = 15f, gras: Boolean = false, couleur: Int? = null) = TextView(this).apply {
        text = t
        textSize = taille
        if (gras) typeface = Typeface.DEFAULT_BOLD
        couleur?.let { setTextColor(it) }
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun bouton(t: String, action: () -> Unit) = Button(this).apply {
        text = t
        isAllCaps = false
        setTextColor(Color.WHITE)
        background = GradientDrawable().apply { cornerRadius = dp(12).toFloat(); setColor(bleu) }
        setOnClickListener { action() }
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(48)).apply { topMargin = dp(8) }
    }

    private fun carte(vararg vues: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(14), dp(16), dp(14))
        background = GradientDrawable().apply { cornerRadius = dp(16).toFloat(); setColor(Color.argb(18, 120, 120, 128)) }
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(14) }
        vues.forEach { addView(it) }
    }

    private fun dessiner() {
        racine.removeAllViews()
        racine.addView(texte("Droplet Relais", 28f, gras = true))
        racine.addView(texte("Ce téléphone porte la puce qui reçoit les paiements. Il transmet au serveur les SMS de MTN et d’Orange, et rien d’autre.", 14f, couleur = Color.GRAY))

        val smsOk = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
        val batterieOk = getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(packageName) == true
        val pret = smsOk && r.appaire && r.expediteurs.isNotEmpty()

        racine.addView(carte(
            texte(if (pret) "● Actif" else "● Incomplet", 18f, gras = true, couleur = if (pret) Color.parseColor("#34C759") else Color.parseColor("#FF9500")),
            texte("SMS transmis : ${r.transmis}    En attente : ${r.file().length()}"),
            texte(if (batterieOk) "Économie de batterie : désactivée pour le relais ✓" else "Économie de batterie active : le relais peut être retardé", 13f, couleur = Color.GRAY),
        ))

        if (!smsOk) racine.addView(bouton("Autoriser la lecture des SMS reçus") { requestPermissions(arrayOf(Manifest.permission.RECEIVE_SMS), 1) })
        if (!batterieOk) racine.addView(bouton("Ne jamais endormir le relais") {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        })

        // ── Appairage ──
        if (!r.appaire) {
            val champ = EditText(this).apply { hint = "Code d’appairage"; minLines = 3 }
            racine.addView(carte(
                texte("Appairer ce téléphone", 17f, gras = true),
                texte("Ouvrez la page d’administration de Droplet Pay sur ce téléphone, onglet « Téléphone relais », touchez « Appairer ce téléphone », copiez le code puis revenez ici.", 13f, couleur = Color.GRAY),
                champ,
                bouton("Coller le code") {
                    val presse = getSystemService(ClipboardManager::class.java)?.primaryClip?.getItemAt(0)?.text?.toString()
                    if (presse != null) champ.setText(presse)
                },
                bouton("Appairer") {
                    val erreur = r.appairer(champ.text.toString())
                    if (erreur != null) { champ.error = erreur; return@bouton }
                    champ.setText("")
                    r.noter("Appairé au serveur")
                    Thread {
                        val exp = Envoi.lireEtat(r.adresse)
                        if (exp != null && exp.isNotEmpty()) r.expediteurs = exp
                        runOnUiThread { dessiner() }
                    }.start()
                    dessiner()
                },
            ))
        } else {
            racine.addView(carte(
                texte("Appairé", 17f, gras = true),
                texte("Serveur : ${r.adresse}\nRelais : ${r.id}", 13f, couleur = Color.GRAY),
                bouton("Oublier cet appairage") { r.oublier(); r.noter("Appairage oublié"); dessiner() },
            ))
        }

        // ── Expéditeurs ──
        val champExp = EditText(this).apply { setText(r.expediteurs.sorted().joinToString(", ")); hint = "ex. mobilemoney, orangemoney" }
        racine.addView(carte(
            texte("Expéditeurs transmis", 17f, gras = true),
            texte("Les noms qui s’affichent en haut des SMS de paiement de MTN et d’Orange sur ce téléphone. Tout autre SMS reste ici.", 13f, couleur = Color.GRAY),
            champExp,
            bouton("Enregistrer") {
                r.expediteurs = champExp.text.split(',').toSet()
                r.noter("Expéditeurs : ${r.expediteurs.joinToString()}")
                dessiner()
            },
            bouton("Envoyer maintenant ce qui attend") {
                Thread { TacheEnvoi.vider(this); runOnUiThread { dessiner() } }.start()
            },
        ))

        // ── Journal ──
        val j = r.journal()
        val lignes = (0 until j.length()).joinToString("\n") {
            val e = j.getJSONObject(it)
            "${DateFormat.format("dd/MM HH:mm", Date(e.getLong("t")))}  ${e.getString("m")}"
        }
        racine.addView(carte(texte("Journal", 17f, gras = true), texte(lignes.ifEmpty { "Rien pour l’instant." }, 13f).apply { gravity = Gravity.START })))
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        dessiner()
    }
}
