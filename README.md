# PlumePDF

Éditeur PDF qui tourne entièrement dans le navigateur (Chrome ou Edge recommandés sur PC). Aucun fichier n'est envoyé sur un serveur.

## Fonctions
- **Police au choix** quand on modifie un texte : ★ police d'origine (celle intégrée au PDF, par défaut), une police de l'appareil, ou un fichier .ttf/.otf
- **Formulaires remplissables** (CERFA…) : texte, cases peigne, cases à cocher, boutons radio, listes ; enregistrement en PDF toujours remplissable ou « aplati »
- **Version téléphone** installable (Android : bouton 📲 Installer ; iPhone : Partager → Sur l'écran d'accueil), bouton 📤 Partager vers mail/WhatsApp
- **Modifier le texte existant** : clic sur un bloc → zone de texte modifiable, déplaçable, redimensionnable, supprimable (Alt+clic = une ligne, clic droit = supprimer le bloc)
- **Zones de texte** : police (Helvetica/Times/Courier), taille, gras/italique, couleur, alignement, interligne, fond, bordure
- **Annotations** : surligner, souligner, barrer (s'accrochent au texte), rectangle, ellipse, ligne, flèche, crayon, cache
- **Images & signature** (mémorisée sur le PC), glisser-déposer ou Ctrl+V d'une capture
- **Pages** : réordonner par glisser, pivoter, supprimer, page blanche, insérer un autre PDF
- Annuler/rétablir, copier/coller, Ctrl+S qui écrase le fichier ouvert (Chrome/Edge)

## Mise en ligne sur GitHub Pages
1. Sur github.com : **New repository** → nom `plumepdf` → Public → Create.
2. **Add file → Upload files** → glisser **tout le contenu** du dossier (index.html, app.js, style.css, README.md et le dossier `lib`) → Commit.
3. **Settings → Pages** → Source : *Deploy from a branch*, branche `main`, dossier `/ (root)` → Save.
4. Après 1-2 minutes : `https://<ton-compte>.github.io/plumepdf/`

Astuce : dans Chrome/Edge, menu ⋮ → *Caster, enregistrer et partager → Installer la page en tant qu'application* pour l'avoir comme un logiciel.

## Limites connues
- Police d'origine : un PDF n'embarque que les lettres qu'il utilise ; les lettres manquantes sont complétées par la même police installée sur l'appareil si elle existe, sinon par la plus proche. L'appli cherche la police du PDF parmi celles installées sur le PC (Chrome/Edge, autorisation « Polices » demandée au premier usage) et l'intègre au fichier. Si elle n'est pas installée, charger son fichier .ttf/.otf dans le panneau, sinon Helvetica/Times/Courier. Les polices en collection .ttc (ex. Cambria) ne sont pas intégrables.
- Le texte d'origine est masqué, pas effacé du fichier : ne pas s'en servir pour caviarder un document confidentiel.
- Caractères hors alphabet latin (→, ≥, emoji…) remplacés par un équivalent simple.

Bibliothèques : [pdf.js](https://github.com/mozilla/pdf.js) (Apache 2.0) et [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT), incluses dans `lib/`.
