---
name: Salaire mensuel des promoteurs
description: Règle d’éligibilité mensuelle et de calcul du salaire par activation directe payée.
---

Le salaire mensuel repose sur les activations payées de Niveau 1 parrainées directement. Le seuil initial est de 10 ventes directes payées dans le mois; une fois atteint, toutes les ventes payées de ce mois sont comptées. Le montant unitaire initial est de 150 FCFA. L’administrateur peut modifier ces deux paramètres. Une vérification n’est permise qu’après la clôture du mois, selon le fuseau Africa/Lome (affiché à l’utilisateur comme GMT). La page principale montre les mois de l’année courante jusqu’au mois en cours; les périodes antérieures restent dans l’historique, paginées, avec vérification disponible si elles sont encore éligibles. Les salaires déjà crédités conservent leur montant historique. Les commissions de parrainage habituelles restent indépendantes de ce salaire.

**Why:** l’utilisateur a demandé un minimum modifiable, a décrit le seuil de 10 et a précisé que toutes les ventes du mois comptent après l’atteinte du seuil.

**How to apply:** conserver ces règles dans les calculs, les écrans utilisateur et les commandes admin; garder l’historique des périodes précédentes accessible sans rescanner toutes les ventes; ne pas modifier les commissions standards ni recalculer les périodes déjà payées.
