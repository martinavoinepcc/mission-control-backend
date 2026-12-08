# Banques du pop quiz

Un document = un fichier `*.json` dans ce dossier. Le serveur les charge au démarrage.

    { "document": { "id": "ABC", "titre": "...", "source": "https://..." },
      "questions": [
        { "id": "ABC-A01", "cat": "Acronyme", "q": "...", "r": "...", "ctx": "...", "p": "9, 15" },
        { "id": "ABC-R01", "cat": "Responsable", "q": "...", "choix": ["A","B","C","D"], "bon": 2, "r": "...", "ctx": "...", "p": "4" }
      ] }

- `id` unique dans toutes les banques (préfixe propre au document). Ne jamais le changer : la progression y est liée.
- `choix` (facultatif) exige `bon` = position de la bonne réponse (0 = A). La correction est alors faite sans IA.
- Après avoir ajouté un fichier : commit + push, le déploiement suffit (aucune migration).
