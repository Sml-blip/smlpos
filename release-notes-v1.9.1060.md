Correctif stabilité & synchronisation v1.9.1060 :
- Échange et annulation de ventes : déblocage de l’échange après synchronisation multi-postes et autorisation des transitions d’annulation / échange auditées sur le serveur sync2
- Numéros de ventes courts : remplacement du UUID complet de 36 caractères par un identifiant court (PC1, Pxxx) pour garder des tickets et factures lisibles
- Impression Seed PC stabilisée : les 24 paramètres d’imprimante (ticket, A4, étiquettes, largeur, DPI, etc.) restent strictement locaux au poste et ne peuvent plus être écrasés par la sync. Le pont d’impression à distance ne tourne que sur le Seed PC, évite les chevauchements, respecte 58mm/80mm, ajoute un délai max de 60s et vérifie le résultat réel avant confirmation
- Étiquettes d’attribution visibles partout : badges « PC Principal · opérateur » (vert) et « Poste / Mobile · opérateur » (violet) affichés sur les ventes, réparations et documents
- APK Android amélioré : scanner caméra code-barres (ML Kit) ajouté au POS, Produits et création/édition produit ; rangées d’actions défilables horizontalement ; attribution d’origine sur l’historique et gestion d’erreurs renforcée
