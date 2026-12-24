---
name: Validation admin des retraits
description: Comportement métier requis pour l’action « Valider » dans l’admin.
---

L’action admin « Valider » d’un retrait met à jour le statut local et son suivi comptable/notificatif de façon idempotente. Elle ne doit jamais soumettre ni renvoyer une demande de paiement au prestataire. Les soumissions financières ont lieu dans le flux initial de création du retrait, pas lors d’une validation manuelle.

**Why:** L’utilisateur veut pouvoir déplacer un retrait déjà payé ou envoyé hors de « En attente » sans relancer le transfert.

Pour un retrait automatique qui peut déjà être chez le prestataire, l’admin doit d’abord lancer « Vérifier ». Si la vérification distante ne donne pas de résultat final, seule une confirmation manuelle explicite et auditée après contrôle chez le prestataire déverrouille Valider/Rejeter. Rejeter rembourse localement; cela ne renvoie jamais le payout.

**Why:** L’utilisateur a demandé de débloquer les retraits déjà réglés ou à rejeter après vérification, sans risquer un double envoi ni permettre un remboursement tant que l’état du prestataire est inconnu.

**How to apply:** Garder l’interrogation distante en GET, journaliser la confirmation manuelle, et ne jamais traiter un résultat réseau incertain comme un refus certain. Les webhooks tardifs ne doivent pas écraser une validation manuelle.

Isoler le démarrage des rapprochements de paiement des tâches facultatives (Chat, missions, etc.). Si un retrait MoneyFusion ne peut pas être vérifié, recopier le code d’erreur et le statut du prestataire sur le retrait affiché à l’admin; réparer de façon idempotente un statut de virement déjà terminal si le retrait est encore en attente.

**Why:** Un échec d’import ou de démarrage d’un autre service ne doit pas désactiver les contrôles de paiement, et une erreur conservée uniquement dans la collection technique du prestataire laisse l’admin sans explication.

**How to apply:** Garder des blocs de démarrage indépendants pour chaque worker, rendre les erreurs de vérification visibles sur la ligne de retrait et tester la réparation sans envoyer un second paiement.

Si le bénéficiaire confirme avoir reçu les fonds alors que le retrait reste en attente, traiter le cas comme un écart de rapprochement de l’opération existante. Ne jamais relancer le transfert ni rembourser automatiquement; rapprocher le statut terminal, les montants et la comptabilité de façon idempotente.

**Why:** L’utilisateur a confirmé que le bénéficiaire reçoit bien les fonds, malgré le statut local qui reste en attente.

**How to apply:** Rechercher la cause de l’écart dans les données MoneyFusion et les statuts locaux. Corriger la normalisation si le contrat du prestataire l’explique; ne pas contourner les contrôles de bénéficiaire ou de montant ni effectuer d’action financière réelle pendant les tests.
