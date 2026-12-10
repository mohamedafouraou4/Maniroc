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

## Animation

Les éléments apparaissent dans l’ordre du fichier. Par défaut, une formule s’écrit en 1 à 3 secondes selon sa longueur, et un texte apparaît en fondu en 1 seconde. La diapositive reste affichée 1,5 seconde après le dernier effet.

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

## Mise en page automatique

Les éléments sont empilés de haut en bas, sous le titre. Si une diapositive est trop remplie, la suite passe sur une nouvelle diapositive intitulée « … (suite) ». Pour une vidéo verticale (`\format{reel}`), la largeur est plus étroite : préférez des paragraphes courts et des formules compactes.

Le placement est un point de départ. Dans l’éditeur, vous pouvez déplacer les éléments, changer leur taille, leurs couleurs et leurs effets.

## Ce qui n’est pas pris en charge

- Les figures (`tikz`, `pgfplots`, `\includegraphics`) et les tableaux (`tabular`) : retirez-les ou remplacez-les par du texte ou une formule.
- Les macros personnelles (`\newcommand`, `\def`) : remplacez-les par leur définition avant l’import.
- Les références et citations (`\ref`, `\eqref`, `\cite`, `\footnote`, `\url`).
- Les commandes de mise en page (`\vspace`, `\centering`, `\newpage`…) sont simplement ignorées.

Toute commande qui n’est pas dans la liste autorisée est refusée, avec le numéro de sa ligne. C’est une mesure de sécurité : seules des commandes mathématiques et de mise en forme sont acceptées.

## Limites

- 100 diapositives par projet, 50 éléments par diapositive.
- 2 000 caractères par paragraphe ou par formule : coupez les paragraphes trop longs.
- 300 000 caractères pour le fichier entier.

## Convertir un cours existant avec une IA

Vous avez un cours en PDF ou en LaTeX ? L’onglet **Prompt pour IA** de ce guide contient un texte à copier dans un assistant IA, avec votre cours en pièce jointe. L’assistant produit un fichier au format Maniroc, que vous importez ensuite. Relisez toujours le résultat : l’IA peut se tromper sur une formule.
