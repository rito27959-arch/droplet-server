package app.dropletmesh.relais

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * Ce que le relais garde sur le téléphone, dans le stockage privé de l'app :
 * l'appairage (adresse, identifiant, clé), les expéditeurs à transmettre,
 * la file des SMS en attente d'envoi et un court journal.
 *
 * La clé ne s'affiche jamais. Elle n'arrive que par le code d'appairage.
 */
class Reglages(context: Context) {
    companion object {
        /** Un seul verrou pour tout le processus : le récepteur et la tâche d'envoi partagent la file. */
        val VERROU = Any()
    }

    private val p = context.getSharedPreferences("relais", Context.MODE_PRIVATE)

    val appaire: Boolean get() = adresse.isNotEmpty() && id.isNotEmpty() && cle.isNotEmpty()
    val adresse: String get() = p.getString("adresse", "") ?: ""
    val id: String get() = p.getString("id", "") ?: ""
    val cle: String get() = p.getString("cle", "") ?: ""

    /** Lit le code donné par la page d'administration. Rend un message d'erreur, ou null. */
    fun appairer(code: String): String? {
        val brut = try {
            String(Base64.decode(code.trim(), Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP))
        } catch (e: IllegalArgumentException) {
            return "Ce n’est pas un code d’appairage."
        }
        val j = try { JSONObject(brut) } catch (e: Exception) { return "Ce n’est pas un code d’appairage." }
        val adresse = j.optString("u")
        val id = j.optString("i")
        val cle = j.optString("k")
        if (!adresse.startsWith("https://") || !id.startsWith("rl_") || cle.length < 32) {
            return "Code incomplet ou adresse non sécurisée."
        }
        p.edit().putString("adresse", adresse.trimEnd('/')).putString("id", id).putString("cle", cle).apply()
        return null
    }

    fun oublier() {
        p.edit().remove("adresse").remove("id").remove("cle").apply()
    }

    /** Noms d'expéditeur à transmettre, en minuscules : « mobilemoney », « orangemoney »… */
    var expediteurs: Set<String>
        get() = p.getStringSet("expediteurs", emptySet()) ?: emptySet()
        set(v) { p.edit().putStringSet("expediteurs", v.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()).apply() }

    // ── La file d'attente : un SMS n'en sort que quand le serveur l'a reçu ──

    fun ajouter(expediteur: String, corps: String, recuLe: Long) {
        synchronized(VERROU) {
            val f = file()
            f.put(JSONObject().put("expediteur", expediteur).put("corps", corps).put("recuLe", recuLe).put("essais", 0))
            p.edit().putString("file", f.toString()).commit()
        }
    }

    fun file(): JSONArray = synchronized(VERROU) { JSONArray(p.getString("file", "[]")) }

    fun remplacerFile(f: JSONArray) {
        synchronized(VERROU) { p.edit().putString("file", f.toString()).commit() }
    }

    // ── Le journal : les 40 derniers événements, pour l'écran ──

    /** Le genre d'un événement décide de son icône et de sa couleur à l'écran. */
    enum class Genre { RECU, PAIEMENT, TRANSMIS, REPORT, REFUS, SYSTEME }

    fun noter(texte: String, genre: Genre = Genre.SYSTEME) = synchronized(VERROU) {
        val j = JSONArray(p.getString("journal", "[]"))
        val nouveau = JSONArray().put(JSONObject().put("t", System.currentTimeMillis()).put("m", texte).put("g", genre.name))
        for (i in 0 until minOf(j.length(), 39)) nouveau.put(j.get(i))
        p.edit().putString("journal", nouveau.toString()).apply()
    }

    fun journal(): JSONArray = JSONArray(p.getString("journal", "[]"))

    var transmis: Int
        get() = p.getInt("transmis", 0)
        set(v) { p.edit().putInt("transmis", v).apply() }

    /** Dernière réponse du serveur à un envoi : la preuve que la chaîne marche. */
    val dernierContact: Long get() = p.getLong("dernierContact", 0L)

    /** Compte un SMS reçu par le serveur, au total et pour aujourd'hui. */
    fun compterTransmis(maintenant: Long = System.currentTimeMillis()) = synchronized(VERROU) {
        val jour = jourDe(maintenant)
        val duJour = if (p.getLong("jourTransmis", -1L) == jour) p.getInt("transmisDuJour", 0) else 0
        p.edit()
            .putInt("transmis", transmis + 1)
            .putLong("jourTransmis", jour)
            .putInt("transmisDuJour", duJour + 1)
            .putLong("dernierContact", maintenant)
            .apply()
    }

    fun transmisAujourdhui(maintenant: Long = System.currentTimeMillis()): Int =
        if (p.getLong("jourTransmis", -1L) == jourDe(maintenant)) p.getInt("transmisDuJour", 0) else 0

    private fun jourDe(t: Long): Long {
        val c = java.util.Calendar.getInstance().apply { timeInMillis = t }
        return c.get(java.util.Calendar.YEAR) * 1000L + c.get(java.util.Calendar.DAY_OF_YEAR)
    }

    fun ecouter(l: android.content.SharedPreferences.OnSharedPreferenceChangeListener) = p.registerOnSharedPreferenceChangeListener(l)
    fun oublierEcoute(l: android.content.SharedPreferences.OnSharedPreferenceChangeListener) = p.unregisterOnSharedPreferenceChangeListener(l)
}
