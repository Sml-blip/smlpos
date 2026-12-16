## Facture journalière automatique à la clôture du soir

- La fermeture de la caisse du soir crée et confirme automatiquement la facture journalière Client Passager, sans confirmation ou aperçu de facture supplémentaire.
- Une notification indique le numéro de la facture créée (ou mise à jour si elle existe déjà).
- Le matin reste sans facture journalière. Les produits NF, ventes annulées et ventes déjà facturées sont exclus comme auparavant.
- Une nouvelle tentative de clôture réutilise la facture du jour : pas de doublon ni de nouvel encaissement ou mouvement de stock.
- La clôture après minuit utilise le jour d’ouverture de la caisse. Le rapport de caisse reste un document distinct.

En cas d’erreur de création de facture, la clôture et le rapport ne sont pas validés partiellement. Aucune modification rétroactive des journées déjà clôturées ni réinitialisation des données.
