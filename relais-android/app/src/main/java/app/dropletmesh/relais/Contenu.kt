package app.dropletmesh.relais

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Block
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.NorthEast
import androidx.compose.material.icons.rounded.Payments
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Sms
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// ── Ce que l'écran affiche, sans rien savoir d'Android ──────────────────────
// L'activité remplit ces valeurs ; les tests de captures aussi, avec des
// données d'exemple. Le dessin est donc vérifié sans téléphone.

data class Evenement(val t: Long, val message: String, val genre: Reglages.Genre)

data class EtatEcran(
    val smsOk: Boolean,
    val batterieOk: Boolean,
    val appaire: Boolean,
    val serveur: String,
    val expediteurs: List<String>,
    val enAttente: Int,
    val transmisJour: Int,
    val transmisTotal: Int,
    val dernierContact: Long,
    val journal: List<Evenement>,
    val maintenant: Long,
) {
    val pret get() = smsOk && appaire && expediteurs.isNotEmpty()
    val statut: Statut get() = when {
        !pret -> Statut.A_CONFIGURER
        enAttente > 0 -> Statut.EN_RETARD
        else -> Statut.EN_SERVICE
    }
    val miseEnRouteFinie get() = pret && batterieOk
}

enum class Statut { EN_SERVICE, EN_RETARD, A_CONFIGURER }

class Actions(
    val autoriserSms: () -> Unit = {},
    val garderEveille: () -> Unit = {},
    /** Rend un message d'erreur, ou null si le code est accepté. */
    val appairer: (String) -> String? = { null },
    val lirePressePapiers: () -> String? = { null },
    val ajouterExpediteur: (String) -> Unit = {},
    val retirerExpediteur: (String) -> Unit = {},
    val envoyerMaintenant: () -> Unit = {},
    val oublierServeur: () -> Unit = {},
)

private fun couleurDe(s: Statut) = when (s) {
    Statut.EN_SERVICE -> Teintes.vert
    Statut.EN_RETARD -> Teintes.ambre
    Statut.A_CONFIGURER -> Teintes.bleu
}

// ── L'écran ──────────────────────────────────────────────────────────────

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EcranRelaisContenu(etat: EtatEcran, actions: Actions, feuilleOuverte: Boolean = false) {
    var feuille by rememberSaveable { mutableStateOf(feuilleOuverte) }
    Column(
        Modifier
            .fillMaxSize()
            .background(Teintes.fond)
            .verticalScroll(rememberScrollState())
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(horizontal = 20.dp),
    ) {
        Entete(etat, actions)
        Heros(etat)
        AnimatedVisibility(
            visible = !etat.miseEnRouteFinie,
            enter = fadeIn() + expandVertically(),
            exit = fadeOut() + shrinkVertically(),
        ) {
            MiseEnRoute(etat, actions, ouvrirAppairage = { feuille = true })
        }
        Expediteurs(etat, actions)
        Activite(etat)
        Confidentialite()
        Spacer(Modifier.height(28.dp))
    }

    if (feuille) {
        val etatFeuille = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val portee = rememberCoroutineScope()
        ModalBottomSheet(
            onDismissRequest = { feuille = false },
            sheetState = etatFeuille,
            containerColor = Teintes.surface,
        ) {
            ContenuAppairage(actions, fini = {
                portee.launch { etatFeuille.hide() }.invokeOnCompletion { feuille = false }
            })
        }
    }
}

@Composable
private fun Entete(etat: EtatEcran, actions: Actions) {
    var menu by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LogoDroplet(Modifier.size(30.dp))
        Spacer(Modifier.width(10.dp))
        Text("Droplet Relais", style = MaterialTheme.typography.titleMedium, color = Teintes.texte, modifier = Modifier.weight(1f))
        Box {
            IconButton(onClick = { menu = true }) {
                Icon(Icons.Rounded.MoreVert, contentDescription = "Plus d’options", tint = Teintes.texteDoux)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = Teintes.surfaceHaute) {
                DropdownMenuItem(
                    text = { Text("Envoyer maintenant ce qui attend") },
                    enabled = etat.appaire && etat.enAttente > 0,
                    onClick = { menu = false; actions.envoyerMaintenant() },
                )
                DropdownMenuItem(
                    text = { Text("Délier ce téléphone du serveur", color = Teintes.rouge) },
                    enabled = etat.appaire,
                    onClick = { menu = false; actions.oublierServeur() },
                )
            }
        }
    }
}

/** La marque Droplet, telle qu'elle apparaît sur dropletmesh.app. */
@Composable
fun LogoDroplet(modifier: Modifier = Modifier) {
    Box(
        modifier.clip(RoundedCornerShape(28)).background(Teintes.rose),
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(R.drawable.icone_avant), contentDescription = "Droplet", tint = Color.White, modifier = Modifier.fillMaxSize().scale(1.5f))
    }
}

// ── Le cœur : l'état du relais, qui respire ─────────────────────────────

@Composable
private fun Heros(etat: EtatEcran) {
    val statut = etat.statut
    val couleur by animateColorAsState(couleurDe(statut), tween(700), label = "couleur")

    // Une salve à chaque SMS que le serveur a reçu : on voit le relais travailler.
    val salve = remember { Animatable(1f) }
    var dejaVu by remember { mutableStateOf(etat.transmisTotal) }
    LaunchedEffect(etat.transmisTotal) {
        if (etat.transmisTotal > dejaVu) {
            salve.snapTo(0f)
            salve.animateTo(1f, tween(1200, easing = FastOutSlowInEasing))
        }
        dejaVu = etat.transmisTotal
    }
    val rebond by animateFloatAsState(
        if (salve.value < 0.25f) 1.08f else 1f,
        spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessLow),
        label = "rebond",
    )

    val infini = rememberInfiniteTransition(label = "onde")
    val t by infini.animateFloat(0f, 1f, infiniteRepeatable(tween(4200, easing = LinearEasing)), label = "t")
    val souffle by infini.animateFloat(0.92f, 1f, infiniteRepeatable(tween(1800, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "souffle")

    Column(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(248.dp), contentAlignment = Alignment.Center) {
            Canvas(Modifier.fillMaxSize()) {
                val c = center
                val r0 = 56.dp.toPx()
                val rMax = size.minDimension / 2
                drawCircle(Brush.radialGradient(listOf(couleur.copy(alpha = 0.22f), Color.Transparent), c, rMax), rMax, c)
                if (statut == Statut.A_CONFIGURER) {
                    // En attente de réglages : un seul anneau qui respire, rien ne part.
                    drawCircle(couleur.copy(alpha = 0.35f), r0 + 18.dp.toPx() * souffle, c, style = Stroke(1.5.dp.toPx()))
                } else {
                    val vitesse = if (statut == Statut.EN_RETARD) 2 else 1
                    for (k in 0 until 3) {
                        val p = ((t * vitesse) + k / 3f) % 1f
                        drawCircle(couleur.copy(alpha = (1f - p) * 0.5f), r0 + (rMax - r0) * p, c, style = Stroke(1.5.dp.toPx()))
                    }
                }
                if (salve.value < 1f) {
                    val p = salve.value
                    drawCircle(couleur.copy(alpha = (1f - p) * 0.9f), r0 + (rMax - r0) * p, c, style = Stroke((7f * (1f - p) + 1f).dp.toPx()))
                }
            }
            Box(
                Modifier
                    .size(112.dp)
                    .scale(rebond)
                    .clip(CircleShape)
                    .background(Brush.verticalGradient(listOf(Teintes.surfaceHaute, Teintes.surface)))
                    .border(1.dp, Brush.verticalGradient(listOf(couleur.copy(alpha = 0.7f), couleur.copy(alpha = 0.12f))), CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.icone_monochrome), contentDescription = null, tint = couleur, modifier = Modifier.size(120.dp))
            }
        }

        Text(
            when (statut) {
                Statut.EN_SERVICE -> "En service"
                Statut.EN_RETARD -> if (etat.enAttente == 1) "1 SMS en attente" else "${etat.enAttente} SMS en attente"
                Statut.A_CONFIGURER -> "À mettre en route"
            },
            style = MaterialTheme.typography.displaySmall,
            color = Teintes.texte,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            when (statut) {
                Statut.EN_SERVICE -> "Chaque paiement MTN ou Orange reçu sur cette puce part aussitôt vers Droplet Pay."
                Statut.EN_RETARD -> "Pas de réseau ou serveur injoignable. Rien n’est perdu : l’envoi reprend seul."
                Statut.A_CONFIGURER -> "Quelques réglages, et ce téléphone encaisse pour Droplet."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = Teintes.texteDoux,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            modifier = Modifier.padding(horizontal = 12.dp),
        )
        if (etat.appaire) {
            Spacer(Modifier.height(22.dp))
            Chiffres(etat)
        }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun Chiffres(etat: EtatEcran) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .clip(RoundedCornerShape(20.dp))
            .background(Teintes.surface)
            .padding(vertical = 14.dp),
    ) {
        Chiffre(etat.transmisJour.toString(), "aujourd’hui")
        Separateur()
        Chiffre(etat.transmisTotal.toString(), "depuis le début")
        Separateur()
        Chiffre(if (etat.dernierContact == 0L) "jamais" else depuis(etat.dernierContact, etat.maintenant), "dernier échange")
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.Chiffre(valeur: String, legende: String) {
    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(valeur, style = MaterialTheme.typography.titleLarge, color = Teintes.texte, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(legende, style = MaterialTheme.typography.labelMedium, color = Teintes.texteDiscret, maxLines = 1)
    }
}

@Composable
private fun Separateur() = Box(Modifier.width(1.dp).fillMaxHeight().padding(vertical = 4.dp).background(Teintes.trait))

// ── La mise en route : une étape à la fois ─────────────────────────────

private class Etape(val titre: String, val detail: String, val fait: Boolean, val bouton: String, val action: () -> Unit)

@Composable
private fun MiseEnRoute(etat: EtatEcran, actions: Actions, ouvrirAppairage: () -> Unit) {
    val etapes = listOf(
        Etape("Lire les SMS reçus", "Pour voir arriver les confirmations de MTN et d’Orange.", etat.smsOk, "Autoriser", actions.autoriserSms),
        Etape("Relier au serveur", "Avec le code de la page d’administration de Droplet Pay.", etat.appaire, "Relier", ouvrirAppairage),
        Etape("Choisir les expéditeurs", "Remplis seuls après l’appairage. Sinon, ajoute-les plus bas.", etat.expediteurs.isNotEmpty(), "", {}),
        Etape("Rester éveillé", "Android n’endormira plus le relais, même écran éteint.", etat.batterieOk, "Régler", actions.garderEveille),
    )
    val courante = etapes.indexOfFirst { !it.fait }
    Carte("Mise en route") {
        etapes.forEachIndexed { i, e ->
            LigneEtape(i + 1, e, active = i == courante, derniere = i == etapes.lastIndex)
        }
    }
}

@Composable
private fun LigneEtape(numero: Int, e: Etape, active: Boolean, derniere: Boolean) {
    val fond by animateColorAsState(
        when { e.fait -> Teintes.vert; active -> Teintes.bleu; else -> Teintes.surfaceHaute },
        tween(400), label = "pastille",
    )
    val coche by animateFloatAsState(if (e.fait) 1f else 0f, spring(dampingRatio = 0.45f, stiffness = 500f), label = "coche")
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(28.dp).clip(CircleShape).background(fond), contentAlignment = Alignment.Center) {
                if (e.fait) {
                    Icon(Icons.Rounded.Check, contentDescription = "Fait", tint = Color.Black, modifier = Modifier.size(18.dp).scale(coche))
                } else {
                    Text("$numero", style = MaterialTheme.typography.labelLarge, color = if (active) Color.White else Teintes.texteDoux)
                }
            }
            if (!derniere) Box(Modifier.width(2.dp).weight(1f).background(if (e.fait) Teintes.vert.copy(alpha = 0.4f) else Teintes.trait))
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f).padding(bottom = if (derniere) 0.dp else 18.dp)) {
            Text(
                e.titre,
                style = MaterialTheme.typography.bodyLarge.copy(fontSize = 16.sp),
                color = if (e.fait) Teintes.texteDoux else Teintes.texte,
                modifier = Modifier.padding(top = 3.dp),
            )
            AnimatedVisibility(visible = !e.fait) {
                Column {
                    Text(e.detail, style = MaterialTheme.typography.bodySmall, color = Teintes.texteDiscret, modifier = Modifier.padding(top = 2.dp))
                    if (active && e.bouton.isNotEmpty()) {
                        Button(
                            onClick = e.action,
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Teintes.bleu),
                            modifier = Modifier.padding(top = 10.dp),
                        ) { Text(e.bouton) }
                    }
                }
            }
        }
    }
}

// ── L'appairage, dans une feuille ────────────────────────────────────────

@Composable
fun ContenuAppairage(actions: Actions, fini: () -> Unit, codeInitial: String = "", erreurInitiale: String? = null) {
    var code by rememberSaveable { mutableStateOf(codeInitial) }
    var erreur by remember { mutableStateOf(erreurInitiale) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 32.dp)) {
        Text("Relier au serveur", style = MaterialTheme.typography.titleLarge, color = Teintes.texte)
        Spacer(Modifier.height(8.dp))
        Text(
            "Sur ce téléphone, ouvre la page d’administration de Droplet Pay, onglet « Téléphone relais », puis « Appairer ce téléphone ». Copie le code et reviens ici.",
            style = MaterialTheme.typography.bodyMedium,
            color = Teintes.texteDoux,
        )
        Spacer(Modifier.height(18.dp))
        OutlinedTextField(
            value = code,
            onValueChange = { code = it; erreur = null },
            placeholder = { Text("Code d’appairage", color = Teintes.texteDiscret) },
            isError = erreur != null,
            supportingText = erreur?.let { { Text(it) } },
            minLines = 3,
            maxLines = 4,
            textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, color = Teintes.texte),
            shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(
                unfocusedBorderColor = Teintes.trait,
                focusedBorderColor = Teintes.bleu,
                unfocusedContainerColor = Teintes.fond,
                focusedContainerColor = Teintes.fond,
            ),
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = { actions.lirePressePapiers()?.let { code = it.trim(); erreur = null } },
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f).height(50.dp),
            ) {
                Icon(Icons.Rounded.ContentPaste, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Coller", color = Teintes.texte)
            }
            Button(
                onClick = {
                    val e = actions.appairer(code)
                    if (e == null) fini() else erreur = e
                },
                enabled = code.isNotBlank(),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Teintes.bleu),
                modifier = Modifier.weight(1f).height(50.dp),
            ) { Text("Relier") }
        }
    }
}

// ── Les expéditeurs ─────────────────────────────────────────────────────

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Expediteurs(etat: EtatEcran, actions: Actions) {
    var nouveau by rememberSaveable { mutableStateOf("") }
    val ajouter = {
        if (nouveau.isNotBlank()) { actions.ajouterExpediteur(nouveau); nouveau = "" }
    }
    Carte("Expéditeurs transmis") {
        Text(
            "Le nom affiché en haut des SMS de paiement. Seuls ceux-là partent vers le serveur.",
            style = MaterialTheme.typography.bodySmall,
            color = Teintes.texteDiscret,
        )
        if (etat.expediteurs.isNotEmpty()) {
            FlowRow(
                Modifier.padding(top = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                etat.expediteurs.forEach { nom ->
                    Row(
                        Modifier
                            .clip(RoundedCornerShape(50))
                            .background(Teintes.surfaceHaute)
                            .padding(start = 14.dp, end = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(nom, style = MaterialTheme.typography.bodyMedium, color = Teintes.texte)
                        IconButton(onClick = { actions.retirerExpediteur(nom) }, modifier = Modifier.size(34.dp)) {
                            Icon(Icons.Rounded.Close, contentDescription = "Retirer $nom", tint = Teintes.texteDiscret, modifier = Modifier.size(16.dp))
                        }
                    }
                }
            }
        }
        OutlinedTextField(
            value = nouveau,
            onValueChange = { nouveau = it.lowercase().filter { c -> !c.isWhitespace() } },
            placeholder = { Text("Ajouter, par ex. mobilemoney", color = Teintes.texteDiscret) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { ajouter() }),
            trailingIcon = {
                IconButton(onClick = ajouter, enabled = nouveau.isNotBlank()) {
                    Icon(Icons.Rounded.Add, contentDescription = "Ajouter", tint = if (nouveau.isNotBlank()) Teintes.bleu else Teintes.texteDiscret)
                }
            },
            shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(
                unfocusedBorderColor = Teintes.trait,
                focusedBorderColor = Teintes.bleu,
                focusedTextColor = Teintes.texte,
                unfocusedTextColor = Teintes.texte,
            ),
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
        )
    }
}

// ── L'activité : ce qui s'est passé, en clair ─────────────────────────

private data class Style(val icone: ImageVector, val teinte: Color)

private fun styleDe(g: Reglages.Genre) = when (g) {
    Reglages.Genre.PAIEMENT -> Style(Icons.Rounded.Payments, Teintes.vert)
    Reglages.Genre.RECU -> Style(Icons.Rounded.Sms, Teintes.bleu)
    Reglages.Genre.TRANSMIS -> Style(Icons.Rounded.NorthEast, Teintes.texteDoux)
    Reglages.Genre.REPORT -> Style(Icons.Rounded.Schedule, Teintes.ambre)
    Reglages.Genre.REFUS -> Style(Icons.Rounded.Block, Teintes.rouge)
    Reglages.Genre.SYSTEME -> Style(Icons.Rounded.Tune, Teintes.texteDiscret)
}

@Composable
private fun Activite(etat: EtatEcran) {
    Carte("Activité") {
        if (etat.journal.isEmpty()) {
            Text(
                "Rien encore. Le premier paiement reçu sur cette puce apparaîtra ici.",
                style = MaterialTheme.typography.bodyMedium,
                color = Teintes.texteDiscret,
            )
        }
        etat.journal.take(12).forEachIndexed { i, e ->
            val s = styleDe(e.genre)
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.size(30.dp).clip(CircleShape).background(s.teinte.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
                        Icon(s.icone, contentDescription = null, tint = s.teinte, modifier = Modifier.size(16.dp))
                    }
                    if (i < minOf(etat.journal.size, 12) - 1) {
                        Box(Modifier.width(1.dp).weight(1f).background(Teintes.trait))
                    }
                }
                Spacer(Modifier.width(12.dp))
                Row(Modifier.weight(1f).padding(top = 5.dp, bottom = 14.dp)) {
                    Text(e.message, style = MaterialTheme.typography.bodyMedium, color = Teintes.texte, modifier = Modifier.weight(1f))
                    Spacer(Modifier.width(10.dp))
                    Text(ilYa(e.t, etat.maintenant), style = MaterialTheme.typography.labelMedium, color = Teintes.texteDiscret, modifier = Modifier.padding(top = 2.dp))
                }
            }
        }
    }
}

@Composable
private fun Confidentialite() {
    Row(Modifier.fillMaxWidth().padding(top = 20.dp, start = 4.dp, end = 4.dp)) {
        Icon(Icons.Rounded.Lock, contentDescription = null, tint = Teintes.texteDiscret, modifier = Modifier.size(16.dp).padding(top = 2.dp))
        Spacer(Modifier.width(10.dp))
        Text(
            "Les autres SMS ne quittent jamais ce téléphone. La clé du relais reste dans son stockage privé et ne s’affiche nulle part.",
            style = MaterialTheme.typography.bodySmall,
            color = Teintes.texteDiscret,
        )
    }
}

@Composable
private fun Carte(titre: String, contenu: @Composable () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(top = 14.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(Teintes.surface)
            .padding(18.dp),
    ) {
        Text(titre, style = MaterialTheme.typography.titleMedium, color = Teintes.texte)
        Spacer(Modifier.height(12.dp))
        contenu()
    }
}

/** Version courte pour les chiffres : « maintenant », « 3 min », « 2 h », « 4 j ». */
fun depuis(t: Long, maintenant: Long): String {
    val s = (maintenant - t) / 1000
    return when {
        s < 45 -> "maintenant"
        s < 3600 -> "${maxOf(1, s / 60)} min"
        s < 86_400 -> "${s / 3600} h"
        else -> "${s / 86_400} j"
    }
}

/** « à l'instant », « il y a 4 min », « il y a 2 h », « hier », puis la date. */
fun ilYa(t: Long, maintenant: Long): String {
    val s = (maintenant - t) / 1000
    return when {
        s < 45 -> "à l’instant"
        s < 3600 -> "il y a ${maxOf(1, s / 60)} min"
        s < 86_400 -> "il y a ${s / 3600} h"
        s < 2 * 86_400 -> "hier"
        else -> SimpleDateFormat("d MMM", Locale.FRANCE).format(Date(t))
    }
}

