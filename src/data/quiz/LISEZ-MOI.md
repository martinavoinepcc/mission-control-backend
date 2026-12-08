# Banques du pop quiz

Un document = un fichier `*.json` dans ce dossier. Le serveur les charge au démarrage.

    { "document": { "id": "ABC", "titre": "...", "source": "https://..." },
      "questions": [
        { "id": "ABC-A01", "cat": "Acronyme", "q": "...", "choix": ["bonne","leurre","leurre","leurre"], "bon": 0,
          "r": "réponse complète", "ctx": "...", "p": "9, 15" }
      ] }

- `id` unique dans toutes les banques (préfixe propre au document). Ne jamais le changer : la progression y est liée.
- `choix` : 4 choix différents, obligatoires ; `bon` = position de la bonne réponse. La page mélange l'ordre à chaque envoi.
- Leurres plausibles : même catégorie (sigles voisins, autres ministères, autres chiffres du document), de longueur comparable.
- Après avoir ajouté un fichier : commit + push, le déploiement suffit (aucune migration).
