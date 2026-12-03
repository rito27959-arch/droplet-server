package app.dropletmesh.relais

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import org.junit.Rule
import org.junit.Test

/**
 * Captures de l'écran rendues sans téléphone (Paparazzi), à partir de données
 * d'exemple. Elles servent à relire le design ; elles ne prouvent pas que
 * l'app marche sur un vrai téléphone.
 */
class CapturesTest {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_6,
        theme = "android:Theme.Material.NoActionBar",
        maxPercentDifference = 0.1,
    )

    private val maintenant = 1_764_000_000_000L
    private fun ilYaMin(m: Long) = maintenant - m * 60_000

    private val enService = EtatEcran(
        smsOk = true, batterieOk = true, appaire = true, serveur = "exemple.up.railway.app",
        expediteurs = listOf("mobilemoney", "orangemoney"),
        enAttente = 0, transmisJour = 12, transmisTotal = 348, dernierContact = ilYaMin(3),
        journal = listOf(
            Evenement(ilYaMin(3), "Paiement reconnu, DC crédités", Reglages.Genre.PAIEMENT),
            Evenement(ilYaMin(3), "SMS de l’opérateur reçu, en route vers le serveur", Reglages.Genre.RECU),
            Evenement(ilYaMin(41), "Transmis, ce n’était pas un paiement entrant", Reglages.Genre.TRANSMIS),
            Evenement(ilYaMin(95), "Envoi reporté : réseau", Reglages.Genre.REPORT),
            Evenement(ilYaMin(1500), "Relié au serveur", Reglages.Genre.SYSTEME),
        ),
        maintenant = maintenant,
    )

    @Test
    fun enService() = paparazzi.snapshot { ThemeRelais { EcranRelaisContenu(enService, Actions()) } }

    @Test
    fun enRetard() = paparazzi.snapshot {
        ThemeRelais { EcranRelaisContenu(enService.copy(enAttente = 2, batterieOk = false), Actions()) }
    }

    @Test
    fun aMettreEnRoute() = paparazzi.snapshot {
        ThemeRelais {
            EcranRelaisContenu(
                EtatEcran(
                    smsOk = true, batterieOk = false, appaire = false, serveur = "", expediteurs = emptyList(),
                    enAttente = 0, transmisJour = 0, transmisTotal = 0, dernierContact = 0, journal = emptyList(),
                    maintenant = maintenant,
                ),
                Actions(),
            )
        }
    }

    @Test
    fun appairage() = paparazzi.snapshot {
        ThemeRelais {
            Box(Modifier.fillMaxSize().background(Teintes.surface).padding(top = 24.dp)) {
                ContenuAppairage(Actions(), fini = {}, codeInitial = "eyJ2IjoxLCJ1IjoiaHR0cHM6Ly9leGVtcGxlIn0", erreurInitiale = "Code incomplet ou adresse non sécurisée.")
            }
        }
    }

    @Test
    fun icone() = paparazzi.snapshot {
        Box(Modifier.fillMaxSize().background(Teintes.fond), contentAlignment = Alignment.Center) {
            LogoDroplet(Modifier.size(192.dp))
        }
    }
}
