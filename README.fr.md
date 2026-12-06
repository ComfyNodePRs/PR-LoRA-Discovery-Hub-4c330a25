# 🧩 LoRA Discovery Hub

**Un gestionnaire visuel de LoRA pour ComfyUI.** Parcourez votre collection locale, réglez l’ordre et la force des LoRA, puis retrouvez votre sélection lorsque vous changez de checkpoint.

🇬🇧 English · 🇫🇷 Français · 🇪🇸 Español · 🇨🇳 简体中文 · 🇹🇼 繁體中文 · 🇯🇵 日本語 · 🇰🇷 한국어 · 🇷🇺 Русский

**[🇬🇧 Read the English guide](README.md)** · **[☕ Soutenir Light_x02 sur Ko-fi](https://ko-fi.com/light_x02)** · [Historique des versions](CHANGELOG.md)

[![LoRA Discovery Hub dans ComfyUI. Deux LoRA sont activés à gauche et la bibliothèque de vignettes occupe la colonne de droite.](assets/0475864034.png)](assets/0475864034.png)

## Installation

**ComfyUI Manager** · Recherchez `lora-discovery-hub`, sélectionnez le paquet de **lightx02** et cliquez sur **Install**. Redémarrez ComfyUI, puis actualisez le navigateur. En ligne de commande, utilisez `comfy node install lora-discovery-hub`.

**Installation manuelle avec Git**

1. Ouvrez un terminal dans le dossier `custom_nodes` de ComfyUI et exécutez la commande ci-dessous.
2. Redémarrez ComfyUI, puis actualisez l’onglet du navigateur.
3. Double-cliquez sur le canevas et recherchez **LoRA Discovery Hub**. Le nœud figure aussi dans **Lightx02 → Discovery Hub**.

```sh
git clone https://github.com/Light-x02/LoRA-Discovery-Hub.git
```

Le nœud utilise les dossiers de LoRA déjà configurés dans ComfyUI, dont `models/loras` et les chemins de modèles supplémentaires. Il applique les fichiers avec le chargeur natif de ComfyUI. Pour mettre à jour une installation Git, exécutez `git pull --ff-only` dans le dossier cloné, puis redémarrez ComfyUI.

## Premier workflow

1. Reliez les sorties **MODEL** et **CLIP** de votre chargeur de checkpoint au hub. Branchez ensuite la sortie **MODEL** du hub au sampler et sa sortie **CLIP** aux encodeurs de prompt. Avec un chargeur de modèle seul, vous pouvez laisser **CLIP** libre ou y connecter un encodeur séparé.
2. Cliquez sur une vignette de la **Bibliothèque**. Le LoRA apparaît à gauche dans la **Sélection active**. Le bouton **Activé** permet de le désactiver. **Solo** permet d’essayer un seul LoRA tout en gardant les autres dans la liste.
3. Réglez la force avec le curseur ou saisissez une valeur. **Liées** ajuste MODEL et CLIP ensemble. **Séparées** permet de les régler indépendamment.
4. Lancez une génération. Les LoRA activés s’appliquent dans l’ordre de la liste. Faites glisser une ligne ou utilisez ses flèches pour la déplacer.

### Lire la barre de réglage du poids

![Barre de réglage d’un LoRA avec la plage conseillée en vert, le curseur rond pour le poids choisi et le trait doré pour le poids conseillé](assets/857460857069.png)

Lorsque l’auteur indique un poids minimum et un poids maximum sur Civitai, la **bande verte** s’étend entre ces deux valeurs sur la barre MODEL. Le **trait vertical doré** marque le poids conseillé par l’auteur lorsqu’il est connu. Le **curseur rond** indique le poids que vous avez choisi. Ces repères s’affichent aussi lorsque MODEL et CLIP sont liés.

Si l’auteur ne fournit pas toutes les valeurs, ouvrez **Fiche → Mes poids conseillés**, complétez les champs **Minimum**, **Conseillé** ou **Maximum**, puis cliquez sur **Enregistrer mes réglages**.

### Branchements

| Branchement | Données transmises |
| --- | --- |
| **MODEL** en entrée et en sortie | Le modèle de diffusion avec les LoRA sélectionnés. |
| **CLIP** en entrée et en sortie | L’encodeur de texte facultatif, avec ses propres forces de LoRA. |
| Sortie **mots_déclencheurs** · texte | Les mots des LoRA appliqués, dans l’ordre de chargement, sans doublons. À connecter à l’entrée des mots déclencheurs de **Prompt Studio**. |
| Sortie **loras_appliqués** · texte JSON | Les fichiers réellement appliqués, dans l’ordre, avec leur SHA-256, leurs forces MODEL et CLIP effectives et l’identifiant de version Civitai lorsqu’il est connu. À connecter à l’entrée des LoRA appliqués d’**Export Studio**. |

Prompt Studio et Export Studio sont facultatifs. Ils font partie de [ComfyUI Lightx02 Image Studio](https://github.com/Light-x02/ComfyUI-Lightx02-Image-Studio).

## Parcourir une grande bibliothèque

Combinez les filtres par dossier, nom, famille de modèles, tags et favoris. Faites glisser la séparation centrale pour élargir la sélection ou la bibliothèque. En bas de la bibliothèque, vous pouvez régler la taille des vignettes, choisir le nombre de LoRA par page et changer de page. **Masquer les vignettes** libère les aperçus de la galerie tout en gardant votre sélection prête à générer. L’interface suit la langue de ComfyUI et utilise l’anglais par défaut pour les autres langues.

<details>
<summary><strong>Fiches, couvertures et synchronisation Civitai</strong></summary>

Le bouton **Fiche** ouvre les détails d’un LoRA, dont sa famille, ses tags, ses mots déclencheurs et les poids indiqués par son auteur. Dans **Mes poids conseillés**, vous pouvez saisir votre minimum, votre valeur conseillée et votre maximum. Effacez un champ pour reprendre la valeur Civitai correspondante. **Ma force** règle votre valeur initiale préférée pour ce LoRA. Vous pouvez aussi choisir une couverture sur votre ordinateur ou dans la galerie Civitai.

Le bouton de synchronisation en bas à droite d’une vignette recherche ce fichier sur Civitai par son empreinte SHA-256. **Synchroniser le dossier** récupère les fiches ou couvertures manquantes dans le dossier choisi et ses sous-dossiers. Suivez les compteurs et les avertissements en bas de la bibliothèque. Vous pouvez arrêter la synchronisation après le fichier en cours. Le message final se ferme avec **×** ou disparaît au bout de 15 secondes.

Les LoRA restent sur votre ordinateur. Un fichier introuvable sur Civitai reste utilisable localement. Si l’auteur ne fournit ni poids conseillé ni aperçu, vous pouvez les renseigner vous-même.

</details>

<details>
<summary><strong>Profils par modèle, mode automatique et combinaisons</strong></summary>

Les **Combinaisons** permettent d’enregistrer une sélection ordonnée sous un nom et de la rappeler à la demande. Les **Profils par modèle** associent une sélection à un checkpoint précis ou à une famille.

1. Connectez le chargeur de modèle et préparez votre sélection.
2. Dans **Profils par modèle**, choisissez **Fichier exact** ou **Famille**, puis cliquez sur **Enregistrer**.
3. Activez **Auto** et changez de checkpoint en amont. Le profil du fichier exact est prioritaire sur celui de la famille. Épinglez les lignes que vous souhaitez conserver au changement de profil. Si aucun profil ne correspond, seuls les LoRA épinglés restent sélectionnés.
4. Désactivez **Auto** pour retrouver votre sélection manuelle.

Le profil actif peut accompagner le workflow enregistré. Utilisez **Autres profils à inclure dans le workflow** pour choisir ceux que vous souhaitez également partager. Le destinataire doit disposer des fichiers LoRA correspondants.

</details>

<details>
<summary><strong>Sauvegarde, fichiers déplacés et dépannage</strong></summary>

Les réglages personnels se trouvent dans `Documents/Comfyui Light_x02/LoRA Discovery Hub/` sur l’ordinateur qui exécute ComfyUI. Fermez ComfyUI et sauvegardez ce dossier entier pour conserver couvertures, réglages des fiches, profils, combinaisons et index des empreintes. Le nœud respecte la redirection du dossier Documents sous Windows et le réglage XDG sous Linux. Sur une installation multi-utilisateur, chaque utilisateur de ComfyUI dispose de ses propres fiches et combinaisons.

- **Un fichier a été renommé ou déplacé.** Gardez-le dans un dossier de LoRA configuré et cliquez sur **Actualiser**. Son empreinte SHA-256 enregistrée permet au hub de le retrouver. Si plusieurs fichiers ont porté le même nom et que l’identité reste ambiguë, sélectionnez à nouveau le bon fichier.
- **Un poids conseillé manque.** Ouvrez la **Fiche**, synchronisez-la ou saisissez vos valeurs.
- **Un LoRA manque dans l’export.** Vérifiez le mode Solo, l’activation de la ligne, le branchement de l’encodeur et les deux forces. La sortie indique les LoRA qui ont effectivement modifié le modèle ou l’encodeur. Deux forces à zéro n’ont aucun effet.
- **Le nœud n’apparaît pas après installation.** Vérifiez que `__init__.py` se trouve directement dans `custom_nodes/LoRA-Discovery-Hub`, redémarrez ComfyUI et consultez les éventuelles erreurs d’importation au démarrage.

</details>
