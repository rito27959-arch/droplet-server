package app.dropletmesh.relais

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * Les couleurs de Droplet, en sombre : noir pur (l'écran du relais reste
 * allumé des heures, les pixels éteints ne consomment rien sur un OLED),
 * surfaces graphite, bleu Droplet pour agir, et trois couleurs d'état.
 */
object Teintes {
    val fond = Color(0xFF000000)
    val surface = Color(0xFF151518)
    val surfaceHaute = Color(0xFF232328)
    val trait = Color(0xFF2E2E34)
    val texte = Color(0xFFF5F5F7)
    val texteDoux = Color(0xFFA1A1AA)
    val texteDiscret = Color(0xFF6E6E76)
    val bleu = Color(0xFF0A84FF)
    val vert = Color(0xFF30D158)
    val ambre = Color(0xFFFF9F0A)
    val rouge = Color(0xFFFF453A)
    val rose = Color(0xFFFF2D55)
}

private val schema = darkColorScheme(
    primary = Teintes.bleu,
    onPrimary = Color.White,
    secondaryContainer = Teintes.surfaceHaute,
    onSecondaryContainer = Teintes.texte,
    background = Teintes.fond,
    onBackground = Teintes.texte,
    surface = Teintes.surface,
    onSurface = Teintes.texte,
    surfaceVariant = Teintes.surfaceHaute,
    onSurfaceVariant = Teintes.texteDoux,
    surfaceContainerLow = Teintes.surface,
    surfaceContainer = Teintes.surface,
    surfaceContainerHigh = Teintes.surfaceHaute,
    outline = Teintes.trait,
    outlineVariant = Teintes.trait,
    error = Teintes.rouge,
)

private val typo = Typography(
    displaySmall = TextStyle(fontSize = 34.sp, lineHeight = 40.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.6).sp),
    titleLarge = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp),
    titleMedium = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    bodySmall = TextStyle(fontSize = 13.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
)

@Composable
fun ThemeRelais(contenu: @Composable () -> Unit) = MaterialTheme(colorScheme = schema, typography = typo, content = contenu)
