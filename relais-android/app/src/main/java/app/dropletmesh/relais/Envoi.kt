package app.dropletmesh.relais

import android.os.Build
import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * L'envoi d'un SMS au serveur, signé comme `src/relais.js` l'attend :
 *   X-Relais-Id, X-Relais-Ts, X-Relais-Nonce,
 *   X-Relais-Sig = HMAC-SHA256(clé, "ts\nnonce\nsha256(corps)") en base64url.
 */
object Envoi {
    sealed class Resultat {
        /** Le serveur l'a reçu : on peut l'enlever de la file. */
        data class Recu(val etat: String, val motif: String?) : Resultat()
        /** Refus définitif (SMS invalide, relais révoqué) : inutile de réessayer. */
        data class Refuse(val erreur: String) : Resultat()
        /** Réseau, serveur indisponible : on réessaiera. */
        data class Plus_tard(val raison: String) : Resultat()
    }

    private val hasard = SecureRandom()

    private fun b64url(b: ByteArray) = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    fun envoyer(r: Reglages, expediteur: String, corps: String, recuLe: Long): Resultat {
        if (!r.appaire) return Resultat.Plus_tard("relais non appairé")
        val texte = JSONObject()
            .put("expediteur", expediteur)
            .put("corps", corps)
            .put("recuLe", recuLe)
            .put("appareil", Build.MODEL ?: "android")
            .toString()
        val octets = texte.toByteArray(Charsets.UTF_8)
        val ts = (System.currentTimeMillis() / 1000).toString()
        val nonce = b64url(ByteArray(18).also { hasard.nextBytes(it) })
        val empreinte = hex(MessageDigest.getInstance("SHA-256").digest(octets))
        val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(r.cle.toByteArray(Charsets.UTF_8), "HmacSHA256")) }
        val sig = b64url(mac.doFinal("$ts\n$nonce\n$empreinte".toByteArray(Charsets.UTF_8)))

        val c = try {
            (URL("${r.adresse}/relais/v1/sms").openConnection() as HttpURLConnection)
        } catch (e: Exception) {
            return Resultat.Plus_tard("adresse invalide")
        }
        return try {
            c.requestMethod = "POST"
            c.connectTimeout = 15_000
            c.readTimeout = 20_000
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            c.setRequestProperty("X-Relais-Id", r.id)
            c.setRequestProperty("X-Relais-Ts", ts)
            c.setRequestProperty("X-Relais-Nonce", nonce)
            c.setRequestProperty("X-Relais-Sig", sig)
            c.outputStream.use { it.write(octets) }
            val code = c.responseCode
            val rep = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}"
            val j = try { JSONObject(rep) } catch (e: Exception) { JSONObject() }
            when {
                code == 200 -> Resultat.Recu(j.optString("etat", "?"), j.optString("motif").ifEmpty { null })
                // Horloge décalée ou nonce déjà vu : un nouvel essai, avec un nouveau nonce, peut passer.
                code == 401 && j.optString("erreur") in setOf("horodatage_relais", "nonce_rejoue") -> Resultat.Plus_tard(j.optString("erreur"))
                code in 400..499 -> Resultat.Refuse(j.optString("erreur", "http_$code"))
                else -> Resultat.Plus_tard("serveur $code")
            }
        } catch (e: Exception) {
            Resultat.Plus_tard("réseau : ${e.javaClass.simpleName}")
        } finally {
            c.disconnect()
        }
    }

    /** Pour l'écran : récupère les expéditeurs réglés sur le serveur. */
    fun lireEtat(adresse: String): Set<String>? = try {
        val c = URL("$adresse/relais/v1/etat").openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 15_000
        val j = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
        c.disconnect()
        val e = j.getJSONObject("expediteurs")
        buildSet {
            for (op in listOf("mtn", "orange")) {
                val a = e.optJSONArray(op) ?: continue
                for (i in 0 until a.length()) add(a.getString(i))
            }
        }
    } catch (e: Exception) {
        null
    }
}
