# Le format LaTeX de Maniroc

Maniroc peut créer une présentation de départ à partir d’un fichier `.tex`. Chaque diapositive du fichier devient une diapositive du projet. Ses paragraphes, formules et listes deviennent des éléments animés, qui apparaissent l’un après l’autre de haut en bas. Vous pouvez ensuite tout ajuster dans l’éditeur.

Pour importer : **Projets → Importer un fichier LaTeX**, puis choisissez le fichier ou collez son contenu.

Le fichier n’est jamais compilé tel quel. Maniroc lit sa structure et vérifie chaque paragraphe et chaque formule avec la même liste de commandes autorisées que l’éditeur. En cas d’erreur, l’import indique la ligne concernée.

## Exemple minimal

```latex
\title{Les sommes de Riemann}
\format{16:9}

\section{Les sommes de Riemann}

\begin{slide}{Définition}
Soit $f$ une fonction continue sur $[a,b]$.

\pause
La somme de Riemann à gauche est
\[ S_n = \frac{b-a}{n} \sum_{k=0}^{n-1} f(x_k) \]
\emphasize{Circumscribe}

\note{Insister sur le fait que les rectangles s'appuient à gauche.}
\end{slide}
```

Un exemple complet est disponible : [exemple.tex](/guide/exemple.tex).

## Structure du fichier

| Commande | Effet |
| --- | --- |
| `\title{…}` | Titre du projet (facultatif). |
| `\format{16:9}` | Vidéo paysage, 16:9 (par défaut). |
| `\format{reel}` | Vidéo verticale 9:16 pour Instagram Reels, TikTok ou YouTube Shorts. `9:16`, `vertical` et `portrait` fonctionnent aussi. |
| `\section{…}` | Une diapositive de titre (grand titre centré). |
| `\begin{slide}{Titre} … \end{slide}` | Une diapositive. Le titre est facultatif. |
| `\begin{frame}{Titre} … \end{frame}` | Comme `slide` : un fichier Beamer s’importe donc presque directement. `\frametitle{…}` est aussi compris. |

Tout ce qui est en dehors des diapositives et des `\section` est ignoré : `\documentclass`, `\usepackage`, `\begin{document}`, le préambule… Vous pouvez donc importer un fichier LaTeX complet.

Les commentaires `% …` sont ignorés.

## Contenu d’une diapositive

### Texte

Un paragraphe (du texte séparé par une ligne vide) devient un bloc de texte. Les mathématiques en ligne s’écrivent entre `$…$`.

Mise en forme possible : `\textbf{gras}`, `\textit{italique}`, `\emph{accent}`, `\underline{souligné}`, `\texttt{machine}`, `\textsf{…}`, `\textsc{…}`, `\textrm{…}`. Un retour à la ligne forcé s’écrit `\\`.

Couleur d’un mot ou d’une partie de formule : `\textcolor[HTML]{FC6255}{mot}` (code couleur à 6 chiffres hexadécimaux), ou un nom simple : `\textcolor{red}{mot}`. Noms reconnus : `red`, `green`, `blue`, `cyan`, `magenta`, `yellow`, `orange`, `purple`, `violet`, `pink`, `brown`, `olive`, `lime`, `teal`, `gray`, `lightgray`, `darkgray`, `black`, `white`. Cela marche aussi entre `$…$` et dans les formules. Dans l’éditeur, inutile de l’écrire : sélectionnez les mots, puis cliquez sur une couleur.

Les accents français, `œ`, `æ`, les guillemets « », ’ “ ”, `…`, les tirets – et —, et le symbole ° s’écrivent directement.

Caractères spéciaux dans le texte : `\%`, `\$`, `\&`, `\#`, `\_`, `\{`, `\}`. Les symboles `^ _ < > |` ne s’utilisent qu’en mode mathématique, entre `$…$`.

### Formules

Chaque formule centrée devient un élément animé (effet **Écriture** par défaut) :

- `\[ … \]` ou `$$ … $$`
- `\begin{equation} … \end{equation}` (et `equation*`)
- `\begin{align} … \end{align}` (et `align*`, `eqnarray`) : alignement sur `&`, lignes séparées par `\\`
- `\begin{gather} … \end{gather}`, `multline` (et leurs versions étoilées)

Les `\label{…}`, `\tag{…}`, `\nonumber` et `\notag` sont retirés : la vidéo n’a pas de numéros d’équation.

Dans une formule, les environnements `cases`, `matrix`, `pmatrix`, `bmatrix`, `vmatrix`, `Bmatrix`, `Vmatrix`, `smallmatrix`, `array`, `aligned`, `gathered` et `subarray` sont acceptés.

### Listes

`itemize` et `enumerate` : chaque `\item` devient une ligne qui apparaît à son tour, précédée d’une puce ou de son numéro.

### Blocs de cours

Ces environnements ajoutent un intitulé en gras devant leur contenu. Un titre entre crochets est repris : `\begin{theorem}[Rolle]` donne « **Théorème (Rolle).** ».

| Environnement | Intitulé |
| --- | --- |
| `definition` | Définition |
| `theorem`, `theoreme` | Théorème |
| `proposition` | Proposition |
| `lemma`, `lemme` | Lemme |
| `corollary`, `corollaire` | Corollaire |
| `property`, `propriete` | Propriété |
| `example`, `exemple` | Exemple |
| `remark`, `remarque` | Remarque |
| `proof`, `preuve`, `demonstration` | Démonstration |
| `exercise`, `exercice` | Exercice |
| `method`, `methode` | Méthode |
| `notation` | Notation |

`\begin{center} … \end{center}` centre son contenu.

### Figures (TikZ et pgfplots)

Un environnement `tikzpicture` devient une **figure** : elle est dessinée par TikZ, comme dans votre document, puis animée **comme au tableau** : chaque trait se trace l’un après l’autre, **dans l’ordre de votre code**, à vitesse régulière (effet `DrawInOrder`, 4 secondes par défaut). Les surfaces et les textes apparaissent en fondu à leur tour. Écrivez donc le code dans l’ordre où vous dessineriez : les axes, puis la courbe, puis les points et leurs noms.

```latex
\begin{figure}[h]
\centering
\begin{tikzpicture}[scale=0.8]
  \draw[->] (-2,0) -- (2,0) node[right] {$x$};
  \draw[->] (0,-0.5) -- (0,4) node[above] {$y$};
  \draw[thick, orange, domain=-1.8:1.8, smooth] plot (\x, {\x*\x});
\end{tikzpicture}
\caption{La parabole $y = x^2$}
\end{figure}
```

- Un `tikzpicture` seul, ou placé dans un flottant `figure`, est accepté. `\centering` et les options `[h]`, `[htbp]`… sont ignorés : la figure est centrée.
- `\caption{…}` devient une légende en italique, placée sous la figure.
- Les graphiques **pgfplots** sont permis : `\begin{axis}[…] \addplot {…}; \end{axis}` à l’intérieur du `tikzpicture`.
- Bibliothèques déjà chargées (pas de `\usetikzlibrary` à écrire) : `arrows.meta`, `calc`, `positioning`, `patterns`, `decorations.pathreplacing`, `decorations.markings`, `shapes.geometric`, `angles`, `quotes`, `intersections`, `through`, `backgrounds`.
- Couleurs : sans couleur précisée, les traits et le texte prennent la couleur par défaut de la figure (blanc, modifiable dans l’éditeur). Les couleurs écrites (`red`, `blue!40`, `\definecolor`…) sont gardées. Évitez le noir, invisible sur fond sombre. Pour colorer une surface, préférez la transparence (`fill=cyan, fill opacity=0.3`) à un mélange comme `cyan!40`, qui se mélange au blanc et paraît très clair sur fond sombre.
- La figure est réduite si besoin pour tenir sur la diapositive. Une grande figure passe seule sur une nouvelle diapositive.

Commandes permises dans une figure : `\draw`, `\fill`, `\filldraw`, `\shade`, `\shadedraw`, `\path`, `\node`, `\coordinate`, `\clip`, `\foreach`, `\pic`, `\matrix`, `\tikzset`, `\tikzstyle`, `\useasboundingbox`, `\addplot`, `\addlegendentry`, `\legend`, `\pgfplotsset`, `\definecolor`, `\colorlet`, `\color`, `\textcolor`, les commandes de mise en forme du texte (`\textbf`…, `\small`, `\large`…), les variables d’une lettre (`\x`, `\i`…), les environnements `scope` et `axis`. Entre `$…$`, toutes les commandes mathématiques habituelles.

Pour des raisons de sécurité, une figure ne peut ni lire de fichier ni lancer de programme :

- pas de `\addplot table`, `\addplot file`, `plot file`, `plot function` (gnuplot), `\addplot graphics`, `\addplot shell` : écrivez les points (`coordinates {(0,0) (1,2)}`) ou la fonction (`{x^2}`) directement ;
- pas de clés qui stockent ou exécutent du code (`.code`, `.store in`, `.initial`, `.get`, `.expanded`…) ;
- pas de macros (`\newcommand`, `\def`, `\pgfmathsetmacro`), ni `\input`, `\includegraphics`.

Un seul `tikzpicture` par figure : pour deux dessins, faites deux figures.

### Dessiner lentement, et en plusieurs étapes

- **Plus lentement** : dans l’éditeur, allongez l’effet de la figure dans la frise (son bord droit) : 8 secondes au lieu de 4 dessinent deux fois plus lentement. À l’import, `\effect{DrawInOrder}` est déjà l’effet par défaut ; un autre effet (`\effect{Write}`, `\effect{FadeIn}`…) le remplace.
- **En plusieurs étapes** (les axes, une pause pour expliquer, puis la courbe) : écrivez plusieurs `tikzpicture` à la suite, qui commencent tous par **le même** `\useasboundingbox`, un rectangle qui contient tout le dessin final, et avec le même `scale`. Ils sont alors dessinés exactement l’un par-dessus l’autre. Mettez `\pause` ou `\wait{…}` entre eux pour le temps de parole, et la `\caption` après la dernière étape.

```latex
\begin{figure}
\begin{tikzpicture}
  \useasboundingbox (-2,-1) rectangle (2,4);
  \draw[->] (-2,0) -- (2,0) node[right] {$x$};
  \draw[->] (0,-1) -- (0,4) node[above] {$y$};
\end{tikzpicture}
\pause
\begin{tikzpicture}
  \useasboundingbox (-2,-1) rectangle (2,4);
  \draw[thick, orange, domain=-1.8:1.8, smooth] plot (\x, {\x*\x});
\end{tikzpicture}
\caption{La parabole $y = x^2$}
\end{figure}
```

Dans l’éditeur, c’est le même principe : deux figures avec le même `\useasboundingbox`, placées à la même position (mêmes X et Y dans le panneau de droite) et à la même taille ; l’effet de la seconde commence après celui de la première.

## Animation

Les éléments apparaissent dans l’ordre du fichier. Par défaut, une formule s’écrit en 1 à 3 secondes selon sa longueur, une figure se dessine en 4 secondes, et un texte apparaît en fondu en 1 seconde. La diapositive reste affichée 1,5 seconde après le dernier effet.

| Commande | Effet |
| --- | --- |
| `\pause` | Attendre 1 seconde avant l’élément suivant. |
| `\wait{2.5}` | Attendre le nombre de secondes indiqué (entre 0 et 60). |
| `\effect{Nom}` | Effet d’entrée de l’élément **suivant**. |
| `\emphasize{Nom}` | Effet d’accent sur l’élément **précédent**. Il se joue juste après son apparition. |
| `\note{…}` | Notes de narration de la diapositive, affichées pendant l’enregistrement de la voix. Elles n’apparaissent pas dans la vidéo. |

Effets d’entrée pour `\effect{…}` :

| Nom | Rendu |
| --- | --- |
| `Write` | Écriture, trait par trait |
| `Create` | Tracé du contour |
| `FadeIn` | Apparition en fondu |
| `GrowFromCenter` | Agrandissement depuis le centre |
| `GrowFromEdge` | Agrandissement depuis le bas (le bord se choisit dans l’éditeur) |
| `SpinInFromNothing` | Arrivée en tournant |
| `SpiralIn` | Arrivée en spirale |
| `AddTextLetterByLetter` | Lettre par lettre |
| `DrawInOrder` | Tracé dans l’ordre du code, à vitesse régulière (par défaut pour les figures) |
| `DrawBorderThenFill` | Contour puis remplissage |

Effets d’accent pour `\emphasize{…}` :

| Nom | Rendu |
| --- | --- |
| `Indicate` | Mise en évidence (grossit et se colore un instant) |
| `Circumscribe` | Encadrement |
| `Flash` | Éclat |
| `Wiggle` | Tremblement |
| `FocusOn` | Focalisation |
| `ApplyWave` | Vague |
| `Blink` | Clignotement |
| `FadeToColor` | Changement de couleur (la nouvelle couleur reste) |
| `ShowPassingFlash` | Trait de lumière qui passe sous l’élément |

Dans l’éditeur, deux autres familles d’effets s’ajoutent à un élément :

- **Sortie** : `FadeOut` (disparition en fondu), `Unwrite` (effacement), `Uncreate` (dé-tracé), `ShrinkToCenter` (rétrécissement).
- **Transformation** : l’élément se transforme en un autre élément de la diapositive, par exemple une formule en la suivante d’un calcul. `TransformMatchingShapes` fait glisser les symboles communs à leur nouvelle place, `ReplacementTransform` déforme l’un en l’autre, `FadeTransform` les fond l’un dans l’autre. Choisissez l’effet sur le premier élément, puis ce qu’il « devient » ; placez le second élément là où il doit arriver.

## Mise en page automatique

Les éléments sont empilés de haut en bas, sous le titre. Si une diapositive est trop remplie, la suite passe sur une nouvelle diapositive intitulée « … (suite) ». Pour une vidéo verticale (`\format{reel}`), la largeur est plus étroite : préférez des paragraphes courts et des formules compactes.

Le placement est un point de départ. Dans l’éditeur, vous pouvez déplacer les éléments, changer leur taille, leurs couleurs et leurs effets.

Dans l’éditeur, le bouton **Figure** ajoute une figure TikZ. Double-cliquez dessus pour modifier son code : l’aperçu se met à jour quand vous arrêtez de taper. Si TikZ ne peut pas la dessiner, son message d’erreur s’affiche dans le panneau de droite. Coller un `\begin{tikzpicture} … \end{tikzpicture}` copié ailleurs crée aussi une figure.

## Ce qui n’est pas pris en charge

- Les images (`\includegraphics`) et les tableaux (`tabular`) : retirez-les, remplacez-les par du texte ou une formule, ou redessinez l’image en TikZ.
- Les macros personnelles (`\newcommand`, `\def`) : remplacez-les par leur définition avant l’import.
- Les références et citations (`\ref`, `\eqref`, `\cite`, `\footnote`, `\url`).
- Les commandes de mise en page (`\vspace`, `\centering`, `\newpage`…) sont simplement ignorées.

Toute commande qui n’est pas dans la liste autorisée est refusée, avec le numéro de sa ligne. C’est une mesure de sécurité : seules des commandes mathématiques et de mise en forme sont acceptées.

## Limites

- 100 diapositives par projet, 50 éléments par diapositive.
- 2 000 caractères par paragraphe ou par formule : coupez les paragraphes trop longs.
- 6 000 caractères par figure.
- 300 000 caractères pour le fichier entier.

## Convertir un cours existant avec une IA

Vous avez un cours en PDF ou en LaTeX ? L’onglet **Prompt pour IA** de ce guide contient un texte à copier dans un assistant IA, avec votre cours en pièce jointe. L’assistant produit un fichier au format Maniroc, que vous importez ensuite. Relisez toujours le résultat : l’IA peut se tromper sur une formule.
