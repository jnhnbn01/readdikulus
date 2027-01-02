# Changelog

## 1.6.2.8
- **Fixed**: the card of a citation had one large blue button that stood out of its row. Its number and arXiv ID are on the left now, and its four actions on the right, all the same size.
- **Fixed**: the fields for keys in Settings line up with the buttons beside them.
- **Fixed**: Escape closes an open menu in Settings, and no longer the whole window with it.
- **Tidied**: some 950 style rules that never had an effect and code that was there two or three times are gone. Everything else looks as before.

## 1.6.2.7
- **Smooth in Low Power Mode**: macOS lets a page like the app's draw only 30 times a second while it saves power, which shows as soon as you drag something. The app draws 60 times a second there too now, and nothing while it rests.
- **PDF Pages at Once**: a page you scroll or jump to shows a picture of itself within a moment and turns sharp when it is drawn, where it used to stay blank. While pages fly by, the app no longer stops to draw each of them.
- **The Text View Keeps Up**: some papers hold a picture of 10,000 by 11,000 pixels, and scrolling past it or resizing the window stood still for seconds. The app shows such a picture as small as it is needed. Resizing the window and opening the sidebar no longer work out the whole text anew.
- **Large, Fast Moves**: making the window much smaller in one go, or holding a divider, takes far less work.
- **Fixed**: the outline at the right edge of the text view stood too far to the left with the sidebar open.

## 1.6.2.6
- **Lighter to Move**: opening and closing the sidebar, resizing the window and scrolling through a PDF for the first time take far less work, which shows most in Low Power Mode. The text view and search open a little sooner too.
- **The Paper Follows**: drag the edge of the window, the sidebar or the panel, and the pages grow and shrink with it at once, instead of when you let go.
- **Sidebars Slide In**: the sidebar and the panel at the right slide when you open them.
- **Fixed**: the divider at the right stood inside the panel. It is in the middle of the gap now, and only the one you hold lights up.

## 1.6.2.5
- **One Frame**: what lies behind the sidebar and the panels is the bar of the tabs, drawn on, and as see-through as Settings says. Before, it had the solid color of the page.
- **The Paper Is a Piece Too**: with the sidebar or a panel open, the paper and the library have round corners on all sides. The pieces begin and end at the same height, and their first rows are level. With all of them closed the paper still has the whole window.
- **Fixed**: the shadow of the sidebar was cut off at the foot of the window, and long lists ended in the middle of a line; they fade out now.

## 1.6.2.4
- **Panels That Float**: the sidebar, the panel at the right, Peek, the card in the Mind Map and the panel at the foot are rounded pieces that lie on the page, with room around them. In dark mode they stand out clearly from what is behind them.
- **Fixed**: in dark mode, black letters in colored equations of the text view could not be seen. In a narrow window Peek lies over the list instead of pressing it together.

## 1.6.2.3
- **A Page Counter You Can Read and Press**: the last version made it too small. Its numbers are larger again, and so are the buttons for larger and smaller, still one above the other.

## 1.6.2.2
- **A Small Page Counter**: the box fits its words now. Point at it for the zoom, with larger and smaller one above the other, so that it stays short.

## 1.6.2.1
- **A Bar with Room**: the bar at the top is higher, so the buttons at its left are no longer cut and the tabs no longer pressed.
- **The Window's Buttons in the Middle**: close, minimize and zoom stand in the middle of the bar, level with everything beside them, and stay there when you open a paper or resize the window.
- **Tabs by Night**: in dark mode the tab you are in is one plain color and stands out clearly from the bar.

## 1.6.2
- **More Room for the Paper**: the strip of buttons at the left and the bar at the bottom are gone. Library, Mind Map, AI Survey, arXiv and AI Ranking stand in a small bar left of the tabs, the tab you are in is one piece with its page as in a browser, and a paper opens over the whole width of the window. The Library button or ⌘B opens the sidebar, and the app remembers it for papers and for the library apart. Settings, opening a PDF, light and dark, Zotero and the rest are under the gear at the top right.
- **A New Icon, and a Look from It**: an R in the letters papers are set in, selected as you select a word. Titles of papers are set in such letters everywhere, what you pick looks like selected text, and one blue stands for everything you press.
- **Peek**: click a paper in any list to see its first page large, with how far you read, what you marked and its links in the Mind Map. Move with ↑ and ↓; a double click or Return opens it.
- **Context**: a new tab beside the paper with the figures, tables, equations and papers the page in front of you speaks of. It follows as you read.
- **Distill Is a Note Too**: what you distill stands among the paper's notes and goes to Zotero with them. Put figures, tables and equations of the paper into it, as in any note. What you wrote before becomes a note when you open the paper.
- **The Whole Mind Map**: every paper a Roadmap has linked is on the map, in groups, with a small overview to move by. The citation graph shares its tab: the dock switches between them.
- **Picks Up Where You Stopped**: the library opens with the page you were on, its section and how many pages are left. How far you have read runs along the foot of the dock.
- **Popups, One by One**: selecting text shows colors, your note and the question to the AI on one sheet. More in the dock has what you use most on top. Copying a citation, layouts, graph settings and quick open are easier to read.
- **Outline with Pictures**: figures and tables as pictures, equations as they are printed, and the appendix folded away.
- **Lists That Use the Window**: arXiv and Hot Papers in two columns, and a Roadmap with its steps at the left and their papers beside them.
- **Fixed**: the menu of Translate in the text view that opened outside the window, and the citation menu that was cut off at the foot of the window.

## 1.6.1
- **Papers You Can See**: every list shows the real first page of each paper: the library, the Mind Map, Hot Papers, arXiv, AI Survey and Roadmap. What you read last lies open at the top of the library. Pages of papers you don't have yet come from alphaXiv, which is asked for them by arXiv number.
- **Shown, Not Only Told**: when an answer, a Distill comment, a note or an Auto Highlight names a figure or a table, it stands right below. In Code, each link has the paper's equation above and the lines that carry it out below.
- **A New Look**: a neutral frame, so that the color on the screen comes from the papers and from your marks. In AI, your question is the heading and the answer the text under it. Lists, empty pages, errors, menus and dialogs look the same everywhere, tabs are all of one width, and there are fewer words to read.
- **Distill Keeps Every Word**: what you write is kept at every key, so nothing is lost when the app closes or a save fails. The same paper in two windows stays one text.
- **Mind Map, Steadier and Faster**: link to any paper from the list, also one that is not on screen. A paper you took off comes back when you make a Roadmap or a Distill of it. Papers the AI could not be asked about are asked about next time.
- **Clean Titles and Abstracts**: formulas are written out (π0.5, VGGT-Ω), and the authors' thanks are gone from the end of titles.
- **Safer Saving**: every file is written whole or not at all, a file that cannot be read is put aside instead of written over, and one error no longer keeps the next changes from being saved.
- **Fixed**: bold text that ends in a link, the card for prompts in AI Survey, the map that jumped while you were searching, the Roadmap that stayed empty for a moment when made again, the update card that covered the status bar, and the dock that turned grey over a white paper in dark mode.

## 1.6.0
- **Distill**: a new tab beside the paper for what you will still need of it in some years, in your own words. The AI writes its own first and keeps it hidden. Stuck? Ask for a hint. When you are done, it holds your text against the paper: what to look at again, what is missing, and what only you saw. Your text is the one that stays.
- **Mind Map**: one map of your papers, at the left edge. The paper you pick stands in the middle and those it is linked to spread to both sides. Every Roadmap you make joins it, and the AI links it to what was there. Distilled papers lie open and solid lines join them. Papers you have stand in a box; those you have never opened are a name only. Draw links of your own, with a line on why. A Roadmap made anew changes only what the old one brought.
- **Color Names**: say what a color means to you, right where you pick it: in the dock, beside selected words, on a mark's card. Show all colors, or only the ones you named.
- **One Pen**: highlight and underline share a button in the dock. Point at it to choose which, and the color.
- **Auto Highlight in the Dock**: it left the right panel for a button beside the pen. Click to turn it on or off, point at it to see what was marked. In Annotation it has a button of its own, as the notes beside the pages do, and its sentences stand between your own marks, and one click makes one yours.
- **Left Edge in Order**: your papers first (Library, Mind Map, Citation graph), then where new ones are found (AI Survey, arXiv), and AI Ranking last. Drag them into an order of your own as before.
- **Roadmap in the Paper**: a roadmap is made and opened from its paper. AI Survey finds papers and nothing else.

## 1.5.6
- **Changes on Both Sides Are Kept**: a highlight that you changed here and in Zotero, on an iPad for example, gets both changes, and both comments stay. Of a note changed on both sides, both versions are kept. A highlight you deleted here comes back if something was written in it in Zotero meanwhile.
- **Only What You Changed Is Sent**: editing the title of a paper no longer touches its other fields. A date such as 2024-03-15 stays whole, and you are asked only when the same field was changed on both sides.
- **Holds Out on a Bad Connection**: dropped requests and a busy Zotero are tried again on their own, and nothing is added twice when an answer gets lost. A list that came only in part is never taken for deleted items.
- **Nothing Fails Silently**: a change Zotero does not take stays in the Tasks tab with the reason, to try again, to overwrite with yours or to discard. Click Zotero in the status bar to get there.
- **Edits without a Connection**: changes in the Info tab are kept and sent later too. Highlights that were not sent yet stay when the paper is removed from the app.
- **Faster Sync**: highlights are sent up to 50 at a time, and a paper where nothing changed takes a single request.

## 1.5.5.2
- **Back and Forward out of the Way**: they are small arrows beside the page number now, not a button over the text. After a jump the arrow says for a moment where it leads back to.
- **A Page Counter like the Dock**: the page number stands in a small bar made like the dock. Point at it for the zoom and the page layout; when you zoom, it shows the size for a moment.
- **Closing Anchor View**: each side has a button that makes it the main view. The buttons over the dock are gone.
- **Short Names in the Dock**: pointing at a button shows its name only, such as Float View or Split View. The list of what you keep in Float View is called Float View List.
- **Translation Progress in the Dock**: a line under the translation button shows how far the translations are. Point at it to see each of them, or to stop one. The window in the corner is gone.
- **Reading Progress You Can See**: the bar at the top of the paper is thicker and orange, over a faint track. In split view it also stays in place over the text.

## 1.5.5.1
- **From a Preview On**: the card over a link now leads further. Keep the figure or the cited paper in sight in Float View, read there beside your place in Anchor View, or click the link to go there.
- **Cited Papers in Split View**: open a reference beside the paper you are reading. One that is in your library opens from there, also when it is not on arXiv. "Open in a new tab" goes to the paper at once, and ⌘[ leads back to the one it was opened from.
- **Float View**: the new name of Popups. It holds cited papers too, and each window has a button to read on beside your place.
- **Fixed, Previews That Did Not Show**: in the text view most links to figures, tables, equations and sections of papers from arXiv had no preview. Citations by name, such as "Guo et al. (2024)", have one now, and so do references like "(Sec. 4.1)" and figures that only the PDF has.
- **Fixed, Wrong or Missing Reference Cards**: in the PDF some citations showed a strip of the page, or the card of the paper next to it in the list. They are now told by the words printed there.
- **Fixed, Anchor View near the End of a Page**: the held page moved down when it was held close to its end. It now stays at the line you were reading.

## 1.5.5
- **Back to Just Where You Were**: after a link, a heading or a reference, the way back brings the page back as it was, with its zoom and its place sideways, also after switching tabs. The button names the section it leads to.
- **Back and Forward**: ⌘[ goes back one step at a time and ⌘] forward again, in the PDF and in the text alike. Jumps from the outline and to key sentences in the PDF can be undone too.
- **Papers Open Where You Left Them**: always at the last place you were reading, in the size you had, not at the latest bookmark. A reference you only looked up is not taken for that place.
- **Reading Progress**: counts up to the references, and only what you read. Glancing at the end of a paper no longer takes it off "Continue reading".
- **A Quieter Page Counter**: while you read it shows only the page. Point at it for the zoom and the page layout.
- **Fixed, Pulled Back in the Text View**: after a jump, adding a highlight could scroll the text back to where the jump had led.

## 1.5.4.5
- **Anchor View Keeps Your Size**: the side that is held shows the page in the size and at the place you were reading it, cut off by its half, instead of making it fit. Click the percentage to fit the width, and once more to go back.
- **Scrolling the Held Side**: the held page can be scrolled with the trackpad or the mouse wheel in any direction, not only dragged. It stays on its page.
- **Closing Anchor View**: a page that was moved sideways comes back where it was.

## 1.5.4.4
- **A New Version Says So**: when an update is out, a card in the corner of the main window tells you and installs it with one click. "Not now" puts it away until the version after that; the button at the top stays.
- **Fixed, PDFs Shown as Missing**: papers whose PDF is on WebDAV or only on this Mac were listed without a PDF. They now have their "Local PDF" label and open from that file. The first sync after this update reads the list of files once, which takes a few seconds.
- **Fixed, a Second PDF in Zotero**: adding a paper that was in Zotero already could attach its PDF once more when the first one was on WebDAV. The file that is there is now used, and never replaced.

## 1.5.4.3
- **Faster, Syncing the Zotero Library**: only the papers that changed are read, several requests at a time, instead of asking for the library page by page. Reading a library of about 570 papers for the first time takes about 2 seconds instead of 5, and adding a PDF no longer reads all of it again.
- **Changes Made in Zotero Come by Themselves**: papers and collections you add, edit or delete in Zotero are fetched when you come back to the window, and every two minutes while it is open. They used to wait for a refresh or a restart.
- **Collections Open at Once**: a collection you have not opened before shows its papers right away, while Zotero is asked for the latest.
- **Fixed, Refresh in the Library**: the button read only the list on screen. Tags, filters and the sidebar now follow too.
- **Fixed, Missed Changes**: when Zotero was busy or the connection broke during a sync, the changes of that moment could be skipped for good. They are now asked for again.

## 1.5.4.2
- **Turning Zoomed Pages**: with one page at a time, a zoomed page is pulled over to the next one with the same push as a page that fits the window. It took a second push before.

## 1.5.4.1
- **Info Tab**: the button that saves is small and at the top right, where it stays while you scroll. It reads "Add to Zotero" for a paper that is not in Zotero, and "Save" for one that is.
- **Tags in the Info Tab**: a tag stays on one line in a narrow sidebar, and three rows of them are shown. The short title and the year are beside each other when there is room.
- **Closing One Side of Split View**: a split tab has a button to close each of its two papers. The other one goes on in the tab.
- **One Page at a Time**: a new button beside the one for two pages shows the PDF page by page. Pull it sideways against a spring until it turns, or press an arrow key. Both buttons show how the pages are now.
- **A Closer Look at the Held Side**: in Anchor View the side that is held shows only its page, which can be zoomed with a pinch and moved, by scrolling or by dragging beside the words. The place you were reading is kept.
- **Corners**: the paper is as round at its corners as a window of macOS, and the colored frame in split view and Anchor View follows them.

## 1.5.4
- **Popups in the Dock**: a new button in the dock opens the paper's popups in a card over it, with their pictures as in the sidebar. The button at its top moves it into the sidebar.
- **Cards of Any Height**: drag the upper edge of the popups or of the AI chat over the dock to change its height.
- **A Tidier Dock**: how the paper is shown, what helps reading on, the pens and the translation stand in groups of their own. Refreshing and citing are behind a More button right of the translation.
- **Split View with One Dock**: the tools above each paper are gone. Click a paper, which gets a colored frame, and the pens, popups, translation and the More menu in the dock work on it.
- **Collections of Several Papers**: the papers selected in the library get their collections with checkboxes. A dash means that only some of them are in it, and what you don't touch stays as it is.
- **Info Tab**: the fields are closer together, tags take two rows and scroll from there, and the short title and the date have a row each. The names of the fields are in English in every language.

## 1.5.3.2
- **Years in AI Ranking**: the first and last year are picked on one slider, over a bar for each year's papers. Drag either end or the span between them, or take the last 3, 5 or 10 years at once.
- **Collections in the Info Tab**: the list to pick collections from is two and a half times as tall.

## 1.5.3.1
- **arXiv and Hot Papers in One Place**: both lists now share one button in the rail and one tab. Switch between them at the start of the dock; what you searched for and picked in each stays as it was.
- **arXiv Search and Tags in the Dock**: the search field is in the dock, and the tags are behind a button there. Point at it to pick any number of them. The tags you picked are named beside the title.
- **Sources of Hot Papers**: All, alphaXiv and Hugging Face are now a switch that names the one you picked, like the tabs of the sidebar.

## 1.5.3
- **Popup List**: a new tab in the left sidebar lists the popups of the paper, each with a small picture and its caption. Fold a popup and show it again where it stood, fold or show all of them at once, go to its place in the paper, or take it off the list. Drag a popup to change the order.
- **Closing a Popup Keeps It**: a popup you close stays in the list instead of being forgotten, also after the app is restarted. Holding the same figure again brings its popup back instead of opening a second one.

## 1.5.2.1
- **Fixed, Changing the Zotero Account**: changes that were waiting to be sent, made offline for example, went to whichever account was connected next. There a new collection could appear in the wrong library, and edits, deletions and changes to annotations could be lost. They now wait for the account they were made in, and Zotero settings show how many are waiting. If you use one account, nothing changes.

## 1.5.2
- **Live Popups**: the area tool in the dock now opens that part of the page itself, not a picture of it. Its text can be selected and copied, its links work and open in the paper's window, your highlights are on it, and it is redrawn sharp when the window is resized.
- **Popups with Captions**: a figure or table in a popup has its caption below it in small print, with the translation when there is one.
- **Popups Come Back**: popups are remembered with their paper, each at its place and size. Closing the tab and opening the paper again brings them back, and switching tabs shows the popups of the paper in front. Closing a popup yourself forgets it.
- **Figures without the Text around Them**: in papers read from a PDF, a figure or table could take in lines of the column beside it, which were then missing from the translation, or a table could end up under its neighbour's caption. The areas now follow the captions, the lines of text and the margins of the page. Papers you already have are read this way after "Make it again".
- **AI Organize Saves a Note**: the wand in the Note panel now writes your highlights up as a note of the paper and opens it, instead of only answering in the chat.
- **Fixed, Keep as a Note**: when the selection started between two sentences of the translation, the note was attached to nothing. The button is now only on answers about a passage you selected.
- **Faster, Opening Papers**: a paper's text now opens without its pictures, which are read one by one as they come into view. The largest papers used to pass 60 MB to the window each time. Going back to a PDF tab shows the page you left at once instead of a blank one while it is drawn.
- **Faster, Adding to Zotero**: adding a paper no longer reads your whole Zotero library again, uses the PDF that is already on this Mac, and asks for what it needs at the same time instead of one after the other.
- **Faster, Marks and Start**: what is needed to place a highlight is kept between highlights, the app starts with less to load, and popup and note windows load only what they show.

## 1.5.1
- **Popups Are Real Windows**: a figure, table, equation or cut-out area held over the paper now opens in a window of its own, so it can be put anywhere, also on another screen. It stays on top until you press its pin, and the button beside the pin leads back to its place in the paper.
- **Closing with the Paper**: popups and note windows close when the paper's tab or window is closed. Esc closes the one in front. What you were writing in a note is saved first.
- **Fixed, Unsent Notes**: "Clear cached papers" deleted notes that were not in Zotero yet. A paper with such notes is now kept, and removing a paper leaves its unsent notes for when it is opened again.
- **Fixed, Glossaries**: clearing translations or papers deleted glossaries you made, and each glossary was listed as a paper of its own in Storage.
- **Fixed, Translations on the Wrong Paragraph**: when a paper that was read from the web page was joined with a copy read from its PDF, or was read again, translations and marks could land on other paragraphs. They now follow their sentences.
- **Fixed, Merging Duplicates**: notes and highlighted PDFs of the duplicates went to the trash with them and disappeared from the merged paper. They are now moved to the paper that stays, and nothing is deleted if that fails. Open tabs go on with that paper.
- **Fixed, Deleted Papers in Open Tabs**: a paper deleted or cleared somewhere else, also in another window, stayed open in tabs and split views and in the recent list.
- **Fixed, Files Left Behind or Cut Short**: a summary or guide that finished after its paper was removed left a file behind, and a PDF whose saving was interrupted was used half finished from then on. The PDFs of papers now count in Storage.

## 1.5
- **Anchor View**: a new button in the dock holds the place you are reading on the left, marked and locked, and leaves the right side free to look around the same paper. Links clicked on the left open on the right. "Back to where I was reading" closes it at the held place; the X stays at the place on the right.
- **Floating Popups**: cut any part of a page with the new dock tool, or press the new button on a figure, table or equation, and it stays over the paper while you read on. Popups can be moved and resized, and lead back to their place.
- **Memos beside the Pages**: a button in the Annotation sidebar shows the memos of your annotations in the margins of the PDF. It is off until you turn it on. Where there is no room, a memo is a small mark.
- **Notes in Their Own Window**: a note can be opened in a separate window, from its card or while it is being written.
- **Printed Size**: 1:1 beside the zoom shows the page as large as it is on paper, on whichever screen the window is.
- **Page Control**: the page number and zoom are now at the top left of the PDF, clear of the translation progress, and take less room.
- **Auto Highlight**: this is the new name of the paper guide. It works as before.
- **Annotation Sidebar**: the filter and buttons are in the first row at any width, the colors below them.
- **Fixed, Adding to Zotero**: while Zotero's list was being fetched after a paper was added, or when that failed, its open tab could turn blank and say the paper couldn't be found. The tab now goes on with the Zotero copy at once, and a tab left behind by this finds its paper again.
- **Fixed, Translation beside the PDF**: scrolling the PDF also scrolled the translation, which got in the way of pointing at a sentence. The translation now moves only when you scroll it or point at a sentence in the PDF.

## 1.4.4.2
- **Fixed, Formulas in Papers Read from a PDF**: a symbol that the PDF draws as a picture, like the π of π₁, was lost, and its subscript was stuck to the word before ("introduce₁"), which then stayed out of the translation. Such symbols are now read, and a subscript or superscript set apart from a word no longer sticks to it.
- **Footnotes, Fractions, Spaces**: citation and footnote numbers after a word (games¹⁹) are no longer part of a formula, small fractions in a line are shown as fractions, and p(a | s) stays one formula. Greek letters from Unicode's math alphabets are drawn in the formula font.
- **Papers You Already Translated**: "Make it again" above the text reads the paper anew. Paragraphs whose text and formulas are the same keep their translation, even when formulas before them changed.

## 1.4.4.1
- **Fixed, New Tabs**: a paper you clicked took over the tab of the one opened before it. Every paper now opens in a tab of its own. To reuse one tab for papers you only glance at, turn preview tabs on in the command palette.
- **Fixed, "In Zotero"**: a paper that was only opened was shown as being in Zotero in arXiv, AI Survey, Roadmaps, Hot Papers and reference cards. Only papers in your Zotero library are now.
- **Adding an Opened Paper**: its translation, highlights, notes, reading position and AI chat move to its Zotero copy, and its open tab goes on with that copy. Before, the old copy stayed and opened again, and marks made on it never reached Zotero.
- **Zotero Copy First**: a paper picked from a list, or typed as an arXiv ID, opens its Zotero copy when there is one.

## 1.4.4
- **arXiv Screen**: a new icon in the left menu, under AI Survey, lists the newest AI papers on arXiv. Pick categories such as cs.CL, cs.CV or cs.RO to narrow the list, and search among those papers by relevance or date. An arXiv ID or a paper link typed there opens that paper.
- **When arXiv Is Busy**: if arXiv refuses the search, the newest list shows the papers it announced on the latest day instead, and says so.
- **Library Search**: the field at the top of the library sidebar now searches your whole Zotero library, from an open paper as well.
- **Faster Opening**: a paper picked from arXiv, AI Survey, a Roadmap or Hot Papers opens as its PDF at once. Its text is read behind it, and several papers opened in a row no longer wait for each other's text.
- **Fixed, Library Tab**: a tab with a long collection name kept its full length. It is now shortened like the others.

## 1.4.3.4
- **Papers Open as Their PDF**: a Zotero paper opened for the first time shows its pages and your Zotero annotations right away. Its text, needed for search, translation and AI, is read behind it.
- **Nothing Starts by Itself**: opening a paper, from the library, a link, Trending or a saved tab, no longer starts a translation. Open the Translation panel and press **Start translating**. Translations made before still show.
- **Roadmap on Request**: the Roadmap view shows the one you made, or a button to make it.
- **Easy Only Switches**: the Easy button and the language buttons of the split view change what is shown. What isn't translated yet offers a button to start.
- **AI Checked When Needed**: whether the Claude, Codex or Antigravity CLI is signed in is looked up when something with AI is on screen, not at every start.
- **Right Sidebar**: it stays closed until you open it for the first time, and is remembered after that.
- **Fixed, Buttons**: since 1.4.3.2 many buttons were drawn as plain text, without their frame or colour. They look like buttons again.

## 1.4.3.3
- **Fixed, Tab Bar**: a double-click on the empty part of the tab bar opened a new tab and also zoomed the window. It now only opens the tab.

## 1.4.3.2
- **Faster, Long Papers**: opening a menu or a panel, or scrolling, no longer works through the whole text of the paper again.
- **Fixed, Split View**: the keyboard shortcut went by the tab the window had first opened with. From a roadmap, it now puts the two papers side by side, as the button does.
- **Legacy Removed**: old code that was switched off and no longer used is gone.

## 1.4.3.1
- **Fixed, Formula Preview**: with a space before the closing `$`, a formula over several lines, or one not closed yet, the card showed only the part before the cursor, or nothing. It now always shows the whole formula, wherever the cursor is in it.
- **Fixed, Formula Preview**: a very long formula is no longer cut off at the edge of the card. The card gets wider and its letters smaller until all of it fits.

## 1.4.3
- **Notes Save Themselves**: what you write is saved on this Mac when you pause, and sent to Zotero a few seconds later. The bar above the note shows whether it is saved. If the app is closed in the middle of a sentence, the text is there when you open it again.
- **Formula Preview**: while the cursor is in a formula, a small card below shows how it will look, and follows as you type.
- **Text Size of Notes**: a button above the note sets the size of the note's text alone. The rest of the Note tab still follows Settings → Font size → Sidebars.
- **Working Offline**: notes are saved here first, connection or not. Notes, annotations and library changes that could not be sent are tried again at the start, when the connection or the window comes back, and in between until everything has arrived. They go out in the order you made them.
- **Both Versions Kept**: when a note was changed here and in Zotero, both are kept as two notes and you are told.
- **Fixed, Notes**: empty lines were added or removed when a note came back from Zotero. Your own lines now stay as you wrote them, and the open note is no longer replaced while you write.
- **Fixed, Sync**: a note deleted offline could come back, a lost reply could make a second copy of a note, annotation or collection, papers with more than 100 notes did not show them all, and a change was dropped when Zotero was busy or its answer was an error.

## 1.4.2.1
- **Fixed, Reference Cards**: the card shown when you point at a citation, figure or section link vanished as soon as the pointer left the link. It now stays while the pointer is in it, so you can press its buttons, scroll it, and select and copy its text. Leaving it, clicking elsewhere or pressing Escape closes it.
- **Fixed, Reference Cards**: a long card near the top or bottom of the window no longer runs past the edge.

## 1.4.2
- **AI Ranking**: a new screen in the left menu ranks universities by their AI papers, with the public data of CSRankings and the same score. Click a school to see its faculty, with links to their home pages and Google Scholar.
- **Areas and Conferences**: choose among AI, Vision, ML, NLP and Web & IR, or turn single conferences on and off, down to just one.
- **Region and Years**: the whole world, a continent or one country, and any span of years since 1970. Your choices are kept.
- **Find and Ask**: look up a school or a person by name, or ask the AI about the ranking you see.
- **Offline**: the data comes from csrankings.org, is checked once a day, and the last copy is shown when there is no connection.

## 1.4.1.1
- **Two Pages Side by Side**: the button moved from the dock to the pill with the page number and zoom. It is not shown while two papers are open.
- **Fixed, Split View in the Dark Theme**: with the paper kept light, the bars above the papers and the page and zoom pill stayed white. They now follow the app's theme.
- **Fixed, Split View**: in a narrow pane the bar above the paper could hide its buttons. Now the title gets shorter first, then the buttons scroll sideways, and the close button always stays.
- **Fixed, Dock**: when the dock has too little room, pointing near its edge scrolls it over the PDF and marking buttons too.
- **Fixed, Narrow Windows**: the paper on the right no longer slides out of the window when there is little room for two.

## 1.4.1
- **Highlight and Underline Tools**: two new buttons in the dock, in the PDF and in the HTML view. Click one and drag over the words, and they are marked at once. The tool stays in hand until you click it again or press Escape.
- **Colours Above the Tools**: point at a tool to see its colours, and pick one to start marking with it. A plain click takes the colour you used last, which is also shown under each icon. Text boxes and area boxes work the same way.
- **Black Text**: text boxes can be black. On dark paper they are shown in the light colour of the page's own text.
- **Dock**: the button for two pages side by side moved next to Translation, and a line separates it from the marking tools.
- **Fixed, Marks in PDFs**: highlights and underlines made in the PDF sat a little too high, so an underline ran through the letters. They now cover the letters down to their tails.

## 1.4
- **Notes, Written Where You Read Them**: notes have a tab of their own in the right sidebar. The list shows short cards, and a click opens a note over the whole sidebar, or in a large view. Markdown is rendered as you type, and only the part your cursor touches shows its marks.
- **Add to the Note**: while a note is open, every figure, table and equation has a button that puts it into the note, under the line your cursor was in. Tables stay tables and equations stay LaTeX. Pictures and tables are saved in the Zotero note as well.
- **Text Boxes and Area Boxes in the PDF**: two new buttons in the dock put a text box on the page, or a frame around a part of it with a memo. Click a box to change its colour, move it or resize it: the corners of a text box scale its letters, its sides change the width. Both are Zotero's own annotations and sync in both directions, and the Annotation tab shows a picture of each area.
- **Page and Zoom**: the page number and zoom moved from the dock to a small pill at the top right of the PDF. It is as see-through as the dock, following Settings → Window transparency.
- **Left Sidebar**: Library, Outline, Annotation and Info are four tabs of their own, drawn as icons with the open one named.
- **Narrower Sidebars**: both sidebars can be made narrower. When there is no room for the open tab's name, only its icon is left, and the narrowest width no longer depends on which tab is open.
- **Type**: titles, collections, outlines and annotations in the sidebars are set in the serif of the paper titles. Tags, short labels and the Info tab's collections stay as they were, and the collection lists are more compact.
- **Fixed, Notes**: a citation or quoted highlight from Zotero keeps its place when something is put in or taken out before it. Tables written in Markdown no longer reach Zotero as plain lines.
- **Fixed, Layout**: the checkboxes in the library and the arXiv search bar are back in their places.

## 1.3.8.1
- **A More Compact Layout**: rows that did one job together now share a line, and boxes that only added frames are gone. The look and the text sizes are unchanged.
- **Library**: the title, search, filters and buttons are on one line, *Continue reading* is one slim card per paper, and more papers fit on the screen. In a long library, rows now grow with the text size instead of cutting it off.
- **Hot Papers**: saving and links sit beside the authors and date. Click a title to open the paper.
- **Guide**: each point is one line with its kind in colour. The coloured dots above the list show or hide a kind, and the marker button turns the marks in the paper on or off.
- **Everywhere Else**: the top bar, sidebars, dock, settings, highlights and command palette take less room, and so do the AI tab's suggestions.
- **Fixed, Selecting Text**: a drag that left the paper could select the whole translation panel or the rest of the paper. A selection now stays in the pane and column it started in, and the pane scrolls along when you drag past its top or bottom.
- **Fixed, Letters in PDFs**: the selection now follows the printed letters. Before, it could be off by a letter or so. You can also start a selection on a link, and a selection no longer gets picked up and carried when you press and hold.

## 1.3.8
- **A Model for Each Kind of Work**: questions, translation, guide and roadmap, code and research can each have a model and reasoning effort of their own in Settings → Model. Whatever you leave alone follows the default.
- **The Model Menu Follows the AI You Are Using**: the menu in the top bar shows the model of the open tab (Translation, AI, Guide or Code), and its row of icons switches between the kinds of work.
- **Cleaner Figure Copies**: for a paper that has a web version, copying, enlarging or asking about a figure in the PDF view uses the web version's picture instead of cutting it out of the page. A figure made of several pictures is still cut from the page. The enlarged view has a copy button too.
- **Fixed, Pictures With the Wrong Figure**: in papers with algorithm boxes or other figures without a picture, the app could put the pictures of later figures one place too early, in the HTML view as well. Papers you already have are checked against arXiv and corrected once, when you open them online. Figures with a row of labels under them no longer lose their picture.
- **Fixed, Reasoning Effort**: switching to a model without the chosen level now picks the nearest lower one instead of going back to the default, and quick changes no longer undo each other. Claude CLI offers Extra high, Codex offers the levels each model really has, and Antigravity's Orchestrator, which takes no level, no longer fails when one was set.
- **Fixed**: the right sidebar can no longer be made so narrow that its tabs lie under the close button, at any text size.
- **Fixed**: copying an equation as an image.

## 1.3.7.1
- **Zotero Highlights No Longer Go Missing**: a paper with several PDFs in Zotero, as after merging duplicates, showed only the highlights of one of them. Now those of all its PDFs appear, and new ones go to the PDF you already mark in Zotero.
- **Follows a PDF You Remove in Zotero**: when the PDF a paper was linked to is deleted there, the paper moves to the one that is left. Papers linked to no PDF at all find theirs again.

## 1.3.7
- **Names on Hover**: pointing at an icon shows its name again, in the right sidebar tabs and on every other icon button. The app draws the names itself now instead of leaving it to the system, which did not always show them.
- **Two Pages Side by Side**: a button beside the zoom in the dock shows the PDF two pages at a time. The view and its size are remembered.
- **Move the Window From Anywhere on the Frame**: every empty part of the top bar, the left sidebar, the status bar and the dock drags the window, not only the top bar's own gaps.
- **Fixed**: the outline marks at the paper's edge no longer lie over the bottom panel; they move up into the space above it.

## 1.3.6
- **Updates From Inside the App**: the app looks for a new version by itself and shows a button in the top bar when there is one. Settings → About downloads, checks and installs it, then opens the app again.
- **A New Right Sidebar**: Translation, AI, Guide and Code are laid out again as quiet cards, the tabs are icons with the open one named, and the sidebar can be dragged to nearly half the window.
- **Find the Code by Itself**: *Find the code automatically* in the Code tab looks for a repository in the paper, then on its project page, then on the web with your AI. A web result is linked only after you confirm it. Repositories that are only on Hugging Face work too.
- **Settings Compared, Readable Again**: parameter names stay in English and formulas are drawn. For a paper linked earlier, link the code again to get the English names.
- **Text Sizes in Points**: Settings has a size of its own for the HTML view, the sidebars and the app.
- **See-Through Frame**: the bars, the left sidebar and the dock let the desktop show through again, as much as you choose in Settings. The paper stays solid.
- **Korean Translations Keep English Terms**: technical terms stay in English unless Korean is clearly the natural word, and the English in parentheses appears only the first time in a paper. Translate a paper again to get the new style.
- **Agent Prompts**: the page fits the settings window at every text size.
- **Fixed**: equations with arrays, tags and similar LaTeX no longer break in the HTML view.

## 1.3.5
- **Icons Instead of Words**: Save, cancel, delete, copy, export, refresh and other buttons whose meaning needs no word are icons across the app, each with its name on hover, and their rows are laid out again to fit. Confirming a deletion still asks in words.
- **Simpler Selection Popup**: The note field is always open and uses the colour picked above it. Translate and Explain are icons in the question field.
- **Icons on PDF Figures**: Copy as image, enlarge and ask are icons, the last one with the logo of your model.
- **Fixed**: The model menu no longer opens behind the side panels. With many tabs open, the library tab no longer lies over the next one: the strip scrolls and keeps the current tab in sight.

## 1.3.3
- **Answers Become Notes**: One click under an AI answer boils it down to a short note. A question about selected text leaves it as a purple highlight on that passage; any other question leaves it among the paper's child notes. Settings can do this by itself for every question about a passage.
- **Child Notes You Can Edit**: The edit and delete buttons of child notes were never visible; now they are, and a note is edited in place. Pictures, tables and citations made in Zotero survive an edit, an edit made offline is sent later, and a note changed on both sides is never silently overwritten.
- **A Smaller Dock**: PDF, Body and Roadmap are one sliding switch with split view right beside it, in single and split view alike. Page and zoom take much less room; click the percentage to fit the width. In split view each paper's own tools (view, refresh, citation) sit in the header above it, so the dock holds only what both papers share.

## 1.3.2
- **Paper and Code**: the *Code* tab in the right sidebar reads the paper's GitHub repository and links each equation and step of the method to the lines that carry it out. The code is only read, never run.
  - **Symbols to variables**: each link lists what the code calls the paper's symbols; point at one and it stands out in the lines. *Step by step* explains the function a few lines at a time.
  - **Where they differ**: differences that could change results are marked apart from mere details, and passages no code was found for are listed.
  - **Settings compared**: the values the paper reports (learning rate, batch size, horizon…) beside the ones in the code, mismatches first. Click a value to go to the paper or to the line.
  - **Browse code**: the whole repository inside the app, with the order a run goes through it, search over files, functions and text, and linked lines that lead back to the paper. Click a name to go to its definition, or on the definition to see where it is used; select lines to ask about them.
  - **Find this in the code**: from any selected sentence or an equation. The small `<>` marks in the paper show only while the Code tab is open.
- **Roadmap Back in the Dock**: the reading roadmap opens over the whole reading area again, from the dock beside PDF and Body, instead of in the right sidebar. The interactive artifact view that had that place is gone; artifacts already made stay on disk but no longer open in the app.
- **New App Icon**: the R of *Read* as a sheet of paper, with a bookmark for its stem, the spell's star in the middle and the wand as its leg. The logo inside the app is the same drawing, and *Read* stands out in the name beside it.

## 1.3.1
- **Reading Guide**: the *Guide* tab marks the paper's key sentences (problem, idea, method, result, limitation) right in the PDF and the text, each with the table or figure behind it, and lists what every symbol and abbreviation means. `⌘⌥↓` and `⌘⌥↑` go from one key sentence to the next.
- **Reference Cards**: hovering a citation shows the cited paper itself: title, authors, venue, citations, abstract, and whether it is in your library. A paper that is on arXiv opens in a new tab with one click.
- **Faster**: a PDF starts loading the moment a paper is opened instead of after everything else, its first page is drawn before the rest is measured, and a long translation no longer freezes the window while it is drawn. Pointing at a sentence marks its counterpart sooner and the panel glides there instead of trailing behind. The app starts with less than half the code, and going back to a paper or PDF you just had open no longer reads it again.
- **Finer Finish**: the sidebar tabs slide, panels fade in, and shadows, cards and buttons are quieter, in the same layout as before.

## 1.3.0
- **PDFs Read Like Web Pages**: papers that aren't on arXiv get a new reader for their text view. It works from the position of every character: words, columns, headings, lists, footnotes and references come out in order, figures are cut from the page with their captions, tables keep their rows and columns, and an equation that can't be written out safely is shown exactly as printed.
- **Papers You Already Have**: a PDF read by an older version is read again when you open it. If it is translated, the text view asks first; translations that still fit, highlights, bookmarks and your place are kept.
- **LaTeX From an Equation's Picture**: *LaTeX* on such an equation has the AI read it once, copies it, and keeps it with the paper. *Ask* now sends the picture along.
- **PDF-Only Zotero Items**: a PDF that sits in Zotero without a parent item shows up in the library and opens like any paper, and a title found in its text no longer leads to the wrong arXiv paper.
- **Tools Keep Your Paper Open**: the citation graph, hot papers, search and Zotero open in a tab of their own instead of replacing the paper you are reading.
- **One Broken Panel Stays One Panel**: if a panel fails, it says so and offers *Try again*; the rest of the window keeps working.
- **Current Claude Models**: Sonnet 5.6 and Opus 5.6 with all their effort levels; choosing an effort no longer makes the Anthropic API refuse the request.
- **Page Numbers**: the PDF's page counter uses the numbers printed on the pages on both sides (485 / 503).
- **Fixes**: a word that is one side of an equation (*Read : …*) is no longer dropped from the text view, and these notes show bold and code as such.

## 1.2.5
- **PDF as the Main View**: papers open as the original PDF, drawn in the app, with what the text view can do. Choose PDF or Body under Settings › General; a paper without a PDF opens as text.
  - Select text to highlight, underline, note, translate or ask; copy figures, tables (LaTeX, Markdown, CSV) and equations (LaTeX) or enlarge them; hover a citation or a link for a preview; follow a link and come back with Back; bookmarks, `⌘F`, and pinch or `⌘+`/`⌘−` zoom.
  - The translation sits in the right sidebar. Pointing at a sentence on either side marks its counterpart on the other. Its figures, tables and equations have the same buttons as the page: copy as LaTeX, Markdown, CSV or an image, enlarge, and ask.
  - **Sticky notes**: right-click anywhere on a page to put one there and write in it; click it to read or edit. They sync with Zotero as sticky notes.
  - **Split view with PDFs**: split view opened from the PDF shows both papers as PDFs, each with its own page, zoom and `⌘F`; each side can switch to its translation. A paper without a PDF shows its text.
- **Stop an AI Answer**: while the AI is thinking or writing, the send button is a stop button. It ends the request itself and keeps what was already written.
- **Sidebars**: the right one has **Translation | AI | Roadmap** tabs, with the section marks at the window's right edge; highlights, notes and paper info moved to the left sidebar (`⌘.`).
- **Dock for the PDF**: page number, zoom and one translation button (the **Easy** switch and the buttons that start a translation are in the translation sidebar); *Open in Preview* is in the citation menu. The refresh menu shows only what fits the view: Sync annotations and Retranslate everywhere, Reload PDF for the PDF, Reload components and Re-fetch for the text. In split view, Roadmap and Compare are icons.
- **Tags You Already Use**: adding a tag to an annotation, or in a paper's Info, lists the ones already in use (annotation tags first, then the library's); type to narrow them, click or press Enter to add.
- **Edit in the Popup**: click the note in a highlight's popup to change it there, and add or remove its tags; it is saved when you leave it.
- **One Sidebar Width**: Library, Outline and Annotations share one width in the left sidebar.
- **Smoother Typing**: typing in the sidebar redraws only the field itself, and reading and saving annotations no longer holds up the window.
- **Citation Icon**: the copy-citation icon in the dock is as large as its neighbours.
- **Annotation Sync Fixes**: a highlight whose text can't be found in the PDF stays on this computer instead of being sent to a made-up spot on page 1, and ones already misplaced that way are moved to the right place; edits made during a sync are no longer overwritten; one refused annotation no longer stops the rest or creates duplicates; syncs of the same paper don't overlap; a sync still waiting when you switch or close a paper is carried out.
- **Split View Annotations**: a highlight or note made in the right-hand paper is saved to that paper; it used to go to the left one.
- **Redesign**: one quiet frame with the work on a single sheet, one set of colours, type sizes and corner radii in light and dark, lists instead of boxed cards, row tools that appear on hover, icons instead of text symbols, and shorter wording.
- **First Launch Fix**: the library no longer crashes when Zotero has never been connected.
- **Import Stability**:
  - arXiv: retries on rate limits and server errors, falls back to the PDF when the HTML page is oversized or its markup breaks the parser, compares a thin LaTeXML conversion with the PDF and keeps the fuller one, explains withdrawn papers and PDFs that aren't ready yet, and drops unexpanded LaTeX macro names (`ltx_ERROR`) from the text.
  - PDFs: the most readable of three extractors is used, with broken font maps, lost word spacing or missing text triggering the next one; ligatures, soft hyphens, zero-width marks and `(cid:NN)` glyph placeholders are cleaned up; encrypted PDFs and non-PDF files get clear messages.
- **Citation Graph Overhaul**:
  - More links from your own files: bibliographies are found under numbered, upper-case and non-English headings ("VII. REFERENCES", "참고문헌"), stop at the appendix, and titles are matched even when the PDF hyphenates them across lines or words drift slightly; old-style arXiv IDs (`hep-th/9901001`) and arXiv DOIs now link too.
  - Zotero papers whose PDF sits in your local `~/Zotero/storage` contribute their references offline, read a few at a time during sync.
  - Citations to the other edition of a paper (arXiv preprint vs. published version) now connect, OpenAlex lookups that came back empty are retried after a while, and the graph stops querying and explains itself when OpenAlex's free daily budget runs out. An optional OpenAlex API key can be saved from that notice.
  - Classification reads the title first, then tags, OpenAlex topics and the paper's abstract, handles plurals and model names (LLMs, ViTs, DINOv2, Qwen2.5), and no longer files Vision Transformers under LLM; papers it still can't place follow the papers they cite (marked *Inferred*).
  - Papers with no citation link get dashed *similar-topic* links to their closest papers and stay inside their cluster instead of drifting off the edge (toggle in the graph settings).
  - Fixed the graph re-reading every downloaded paper on each load.
- **Translation Toggle**: the reader dock shows `EN | KO` (the code follows your translation language) plus a single **Easy** switch, in single view and for each side of split view.
- **Open Without Saving to Zotero**: Open (from search, hot papers, roadmaps, the AI finder or a typed arXiv ID/link) now just fetches and translates the paper to read; it goes into Zotero only through an explicit "+ Add to Zotero" (or the browser capture link). Papers you only opened can be cleared with the cache settings.
- **Ask About a Figure, Table or Equation**: hovering one now shows an Ask button beside the copy formats; it opens the AI chat with that equation's LaTeX, the table (as Markdown) or the figure's caption quoted, and asks for an explanation. For a figure the picture itself goes to the model too: as an image block to the Anthropic, OpenAI-compatible and Gemini APIs and to Claude Code, with `--image` to Codex, and as a file that Antigravity opens in its private working folder. A model that can't take images answers from the caption and the paper and says so.
- **Not in Zotero**: a new library view, next to Unfiled and Duplicate items, gathers the papers you opened to read without saving them to Zotero; each can be opened, added to Zotero, or deleted along with its translation.
- **Scrolling Fixes**: scrolling no longer snaps back while a translation is still streaming in, and the page keeps scrolling when the pointer is over a wide equation, table or code block.
- **Highlights Across Page Breaks**: a highlight or underline that runs from the bottom of one page onto the next now syncs to Zotero as one annotation covering just the selected text on both pages (`nextPageRects`), instead of also painting the footnotes, page number and blank space at the page break.
- **Dock & Popup Fixes**: the refresh button's dropdown arrow no longer spins along with it; the first chat bar opened from the reader dock now matches the dock's width, the dock morphs into the chat bar in place instead of swapping, the `Body | Roadmap | Artifact | PDF` switch is a compact icon group with tooltips, and the selection popup keeps the bookmark button inside the bubble.

## 1.2.4
- **Research Workspace**:
  - **Status bar** along the bottom: breadcrumb of the section you're reading (click a crumb to jump to its sibling sections), translation progress, reading status, problem count, Zotero sync and offline queue, the active model with this run's estimated token use, layout presets, focus mode, and the **Library Q&A** switch.
  - **Outline explorer**: a `Library | Outline` switch in the sidebar lists the paper's sections as a collapsible tree plus its figures, tables and equations, follows your scroll position, and jumps on click.
  - **Quick open** (`⌘P`) for open tabs and papers (recent first, with reading status and progress), and **Go to symbol** (`⌘⇧O`, or `@` in quick open) for any section, figure, table or equation in the current paper.
  - **Focus mode** (`⌘⇧↩`) hides every panel for distraction-free reading; `Esc` brings them back.
  - **Layout presets** (Reading, Note-taking, Compare, Review with PDF + notes, Explore) from the status bar or `⌘K`, plus saving your own arrangement.
  - **Bottom panel** (`⌘J`) with **Problems** (model setup, translation errors, untranslated paragraphs, Zotero sync), **Tasks** (running translations with stop, AI calls in flight, waiting Zotero changes) and **AI activity**.
  - **AI activity history & usage ledger**: every question, summary, explanation, glossary extraction, retranslation and artifact is logged per paper with its answer, and estimated tokens are totalled for this run, all time, by model, by task and by paper.
  - **Preview & pinned tabs**: papers opened from the library reuse one italic preview tab until you read on, take notes, double-click or pin it; pinned tabs stay compact at the left and ignore `⌘W`. Tabs gain a right-click menu (keep open, pin, move to new window, close others).
  - **Tear a tab into its own window**: drag a paper tab down out of the tab bar, or use `⌘⇧N`, to read it in a separate window; menu shortcuts follow the focused window.
  - **Reading workflow**: papers move through *To read → Reading → Done / Revisit* on a drag-and-drop **Reading board** (`⌘⇧R`); progress and last-opened time are tracked per paper, and the library shows **Continue reading** cards. Marking *Done* also checks the paper as read.
  - **Customizable shortcuts**: workspace commands can be rebound in `Keyboard shortcuts (⌘/)`, with conflict checks and per-key or full reset.
- **Reading Tools**:
  - **Copy equations as LaTeX** (raw or `$$…$$`) and **tables as Markdown or CSV** from a hover control.
  - **Citation & cross-reference hover previews**: hovering a numbered citation shows the reference (with copy and arXiv link); hovering “Figure 3”, “Table 2” or a section link shows that figure, table or heading in place.
  - **Glossary terms in the paper**: terms from the paper glossary are underlined in the original text with their agreed translation on hover (toggle from `⌘K`), without touching annotation offsets.
  - **Reader ↔ PDF sync**: switching to PDF opens it at the passage you were reading, and switching back returns the reader to the passage on screen in the PDF.
- **Library Q&A (opt-in)**: when switched on in the status bar, the assistant answers from passages retrieved across your whole library (at most 10 excerpts, ~9k characters per question to keep token use bounded), cites them as numbered sources, and each source chip opens its paper at that passage. It is off by default and keeps its own conversation.
- **Design Polish**: unified focus rings and selection color, quieter hover scrollbars, softer dialog entrance and shadows, a clearer selection bar in the command palette, an accent marker on the current tab, and reduced-motion support for all new animations.

## 1.2.3
- **Reader & Inspector Layout Fixes**:
  - Fixed the paper reader overflowing under the right Inspector and showing a horizontal scrollbar when the sidebar was opened; the paper view now stays inside its own column in Body, Roadmap, PDF, and Artifact views.
  - Narrow windows (≤ 960px) now open the Inspector as a floating right-side drawer instead of pushing it past the last page of the paper, and the native PDF view stops at the drawer's edge instead of drawing over it.
  - The Inspector width now keeps at least `380px` for the paper (your saved width comes back in wider windows), the Edge TOC minimap follows the resized Inspector width, and the PDF viewer height matches the top bar.
- **Keyboard & Search Fixes**:
  - `⌘F` in Split View now scrolls the pane to each match, and `⌘.` only toggles the Inspector while a paper is open.
- **Reliability**:
  - A translation worker that stops unexpectedly now ends the job with a retryable error instead of leaving the paper stuck on "translating" until restart.
  - Unified clipboard copying (code blocks, AI answers, citations) with a fallback when the system clipboard refuses, and cleaned up a leftover duplicate layout rule.

## 1.2.2
- **Unified Floating Liquid Glass Dock across AI Survey, Hot Papers & Citation Graph**:
  - **AI Survey**: Removed top and bottom bars; consolidated `Find papers | Roadmap`, upward **Prompt feedback**, `New chat`, and the inline chat composer into a single floating Liquid Glass bottom dock while keeping saved roadmaps cleanly pinned at the top.
  - **Hot Papers**: Removed the top bar and moved all controls into a compact floating bottom dock featuring icon-only source filters (All grid, alphaXiv `X`, Hugging Face smiley), `3D | 7D | 30D`, Popular/Recent icons, inline search, icon-only refresh, and a morphing AI chat button (`Summarize trends` + live trending context).
  - **Citation Graph**: Removed the top bar for a 100% full-canvas graph; placed the Zotero collection selector between the grouping dropdown and Cluster toggle in the top-left HUD, moved the Settings gear popover to the right of the repulsion slider, pinned the vertical collapsible domain legend at top-right (with side-by-side paper inspector), and added a compact floating bottom dock (`Force | Timeline`, search, tight zoom pill, Unindexed counter, icon-only sync, and morphing AI chat).
  - **Seamless Same-Width AI Dock Morphing**: Locked exact toolbar pill dimensions across Reader, Hot Papers, and Citation Graph via `ResizeObserver` so clicking the right AI button expands smoothly leftward into the chat bar with zero layout jump.
- **Craft, Keyboard Ergonomics & Performance Polish**:
  - Added **drag-to-reorder open tabs** (plus double-click empty tab strip to open a new tab), **`⌘⇧T` Reopen Closed Tab** (15-tab stack), **`⌘L` Focus Floating AI Dock**, **`⌘⇧L` Quick Light/Dark Toggle**, and synced `Shortcuts (⌘/)` & `Command Palette (⌘K)` with all workspace actions.
  - Added a zero-rerender GPU-composited **`4px` lime-green reading progress bar** at the top of the paper reader, debounced workspace session writes (`180ms`), eliminated per-render `Set` allocations and linear translation counts in `App`, fixed the last undefined CSS variable (`--err` → `--danger`), and added global `:focus-visible` keyboard rings + `prefers-reduced-motion` support.
  - Replaced tiny text carets (`▾`, `▸`) and undersized `+` / `↻` / `×` glyphs across the entire app with crisp, consistently sized vector icons, and tightened overall toolbar proportions (`42px` topbar/headers, `28px` uniform controls).

## 1.2.1
- **Activity Rail & Navigation Polish**:
  - Made the top Activity Rail workspace icons **drag-and-drop reorderable** with persistent order (`readdikulus.railOrder.v1`), while keeping bottom utility actions fixed (**Add PDF**, **Light/Dark Theme Toggle**, and **Settings** with a precision gear icon).
  - Scoped the Zotero Collections Explorer sidebar exclusively to library, reader, and search views; removed the redundant topbar toggle button and upgraded the Library/Reader rail icon to use the parallel bilingual icon and act purely as a sidebar toggle when already reading a paper (and jump to All Papers from other workspaces).
  - Replaced the Hot Papers rail icon with a crisp flame silhouette and replaced hardcoded `"Ask Claude"` strings across the assistant bars and AI Survey with the active connected AI agent name.
  - Temporarily disabled **Literature Matrix**, **Synthesis Notes**, and **Experiment Lab** (along with their `Settings → Agent prompts` Markdown harnesses) via a single `ENABLE_RESEARCH_WORKSPACES` feature flag in `src/features.ts` to keep the workspace focused (see **Temporarily Disabled** at the bottom).
- **Reader-Only Light Mode & Settings About Tab**:
  - Added **`Keep paper reader in light mode`** in `Settings → General` so you can keep the paper reading canvas bright white with crisp figures and highlights while the surrounding chrome stays in dark mode.
  - Added a dedicated **`Settings → About`** tab housing version info, **App updates**, developer profile (**Hyeonbeen Jeon**, clickable email & `jnhnbn01.github.io` link), and **OpenPaper** acknowledgements.

## 1.2.0
- **Hot Papers Feed (`Hot Papers` Workspace)**:
  - Added a dedicated **Hot Papers** workspace aggregating trending AI papers in parallel from **alphaXiv** (`api.alphaxiv.org/papers/v3/feed`) and **Hugging Face Daily Papers** (`huggingface.co/api/daily_papers`) with upvotes/likes, views, comments, and GitHub stars, deduplicating cross-platform papers.
  - Mapped every paper to its canonical **arXiv ID & URL** (falling back to alphaXiv or Hugging Face only when no arXiv ID exists), with 1-click **Open**, **+ Add to Zotero**, and **Open on arXiv** buttons, plus source, time-range (`3D / 7D / 30D`), sort (`Popular / Recent`), and search filters.
- **Chronological Timeline View & Lineage Roles**:
  - Upgraded the Citation Graph **Timeline view** with domain swimlanes, Bezier citation arcs, topology-aware lineage role classification (`Foundation`, `Bridge`, `Frontier`, `Branch`), diagonal (`y = x`) top year labels to eliminate overlaps, and an isolated **`N/A`** unknown-year column.

## 1.1.9
- **Full-Library Citation Lineage Graph Overhaul**:
  - Expanded the Citation Graph beyond locally downloaded papers to unify the **entire Zotero library + local papers** via parallel **OpenAlex** batch DOI and 3-stage title matching (recovering DOI-less landmark papers like GPT-1/2/3/4 and merging arXiv/conference editions), plus a collapsible **`Unindexed papers`** sidebar for selective re-querying and persistent manual citation links.
  - Added **5 grouping & clustering modes** (`AI Subfield`, `AI Agent Domains`, `Zotero Collections`, `Custom Domains`, `Lineage Role`), organic full-coverage **2D Gaussian + KDE cluster clouds**, **macro → micro OpenAlex sub-topic drill-down** on legend clicks, uniform high-clarity nodes with **hover-only concentric impact ripples + floating impact HUD**, and `O(N)` spatial-grid physics with dirty-flag canvas rendering.

## 1.1.7
- **Interactive Paper Artifact Studio & Persistent AI Survey State**:
  - Added **Interactive Paper Artifact Studio** (`Artifact` view in the Reader Dock and Info Inspector) generating figure-backed interactive HTML/SVG/JS explainers via `window.RD_FIGS`, with lightbox figure zoom, iterative AI editing, persistent saved artifacts, and built-in automatic `artifact.md` prompt harness upgrades.
  - Persisted AI Survey chat history and saved Reading Roadmaps across app restarts.

## 1.1.5
- **4-Zone Shell & Chrome-Style Split Tabs**:
  - Overhauled the app layout into a unified 4-zone macOS shell (**Activity Rail + Explorer Sidebar + Editor Stage + Resizable Inspector**), fixed macOS traffic-light spacing with a full-width top tab strip, and fixed bottom dock z-ordering beneath right panels.
  - Upgraded **Split View (`⌘\`)** to store split state per tab as a **Chrome-style halved tab** (`Paper A | Paper B`) with symmetric Left/Right paper selectors, independent scroll containers, a draggable center divider, 3-state cycle (**`Original → Translation → Easy`**), centered split toggle, distinct bilingual/split icons, and hover-edge auto-scrolling on narrow docks.

## 1.1.3
- **Hybrid Local Semantic & BM25 Search (`⌘K`) & Resource Badges**:
  - Upgraded `⌘K` Command Palette search to `library_search_hybrid`, fusing BM25 scoring, AI concept synonym expansion (`3DGS`, `KV cache`, `quantization`, `LoRA`, `RAG`, `VLM`, `RLHF`, `MoE`, etc.), and character n-gram similarity across titles, body text, translations, highlights, and notes.
  - Added automatic **GitHub / Hugging Face / OpenReview / Project** code & resource badges on papers and instant `shortTitle` library search.

## 1.1.0
- **Split Pane (`⌘\`), Workspace Persistence & Initial Citation Graph**:
  - Added a toggleable secondary Split Pane beside the Reader for **Paper A ↔ Paper B** side-by-side reading (with one-click **Compare with AI**), automatic session persistence (`readdikulus.workspace.v1`) restoring open tabs and views across launches, and the initial **Citation Lineage Graph**.

## 1.0.7
- **Docked AI Side Panel**:
  - Added an **AI** tab directly inside the right sidebar alongside **Highlights**, **Notes**, and **Info** so researchers can chat and jump to citations continuously while scrolling the paper.

## 1.0.4
- **AI Research Prompt Upgrade, User Annotation Context & Unified Agent Harnesses**:
  - Upgraded `ask.md` and `summary.md` to AI research analysis axes (Problem & Motivation, Core Method & Math Intuition, Experiments & Ablations, Limitations), automatically injected saved highlights/notes into `ask_claude` and `summarize_paper`, externalized `compare.md` into `src-tauri/prompts/`, and added 1-click **Explain** on text selection plus **AI organize** for highlights.

## 1.0.2
- **Clickable Grounded Citation Chips (`[§3.2]`, `[Eq. 4]`, `[Table 2]`, `[Fig. 3]`)**:
  - AI answers and briefings attach clickable grounded citation chips that resolve directly against the paper's `ReferenceIndex`, scroll smoothly to the exact block, flash-highlight it, and arm the `← Back to spot` (`⌘[`) jump-back button.

## 1.0.0
- **Rich AI Research Markdown & KaTeX Renderer (`RichMarkdown`)**:
  - Replaced plain-text AI responses across `Ask AI`, `Paper Summary`, `Docked AI`, and `Compare Papers` with a streaming-safe renderer supporting GFM tables, KaTeX inline/display math (`$...$` / `$$...$$`), syntax-highlighted fenced code blocks with one-click copy, and alert callouts.

## 0.9.9
- **Per-Language Live Agent Prompt Harnesses (`prompts/<lang>/*.md`)**:
  - Extracted all 14 built-in AI system prompts (`SYSTEM_PROMPT`, `EASY_PROMPT`, `PLAIN_TEMPLATE`, `EASY_TEMPLATE`, `PROMPT_TEMPLATE`, `PLAN_PROMPT`, `PICK_PROMPT`, `PLAN_TEMPLATE`, `PICK_TEMPLATE`, `ASK_TEMPLATE`, `SUMMARY_PROMPT`, `SUMMARY_TEMPLATE`, `GLOSS_TEMPLATE`) verbatim into `src-tauri/prompts/` (`ko/*.md` + `template/*.md`) as the single source of truth, deleting all duplicated hardcoded Rust prompt constants.
  - Stored editable Markdown harnesses separately per target language under `<app_data>/prompts/<lang>/` (`translation.md`, `translation_easy.md`, `roadmap.md`, `survey_plan.md`, `survey_pick.md`, `ask.md`, `summary.md`, `gloss.md`) so switching languages loads clean language-specific instructions with zero cross-language dilution.
- **Agent-Driven Prompt Editor in Settings (`Settings → Agent prompts`)**:
  - Added a dedicated **Agent prompts** pane showing the active language's raw Markdown text (`<pre>`) directly paired with a chat input bar below so your connected AI agent revises the `.md` file from natural-language requests, with **Undo**, per-file **Reset to default**, **Reset all**, and a 1-sentence change summary.
- **In-Context Prompt Feedback across Translation, Roadmap & AI Survey**:
  - Added contextual **Prompt feedback** triggers directly inside the **Reader bottom dock** (`Refresh ▾ → Prompt feedback…` for `translation.md` / `translation_easy.md` / `gloss.md`, with 1-click **Retranslate now**), the **Roadmap** header (with 1-click **Rebuild roadmap**), and the **AI Survey** header (`survey_pick.md` / `survey_plan.md` / `roadmap.md`) so feedback is applied straight to the active language's `.md` harness by your connected AI agent.

## 0.9.8
- **Zero-Prompt Encrypted Local Credential Vault (`secrets.vault`, mode `0600`) & Startup Hang Fix**:
  - Replaced repeated startup macOS Keychain login prompts (caused by ad-hoc signature CDHash changes across rebuilds) with a local machine-bound encrypted vault (iterated SHA-256 KDF + SHA-256 CTR + HMAC-SHA256, owner-only `0600` permissions) so API keys and WebDAV passwords stay encrypted at rest with **zero** startup popups.
  - Added an optional one-click **Import from Keychain** button in `Settings → General → Credential storage` (attributes-only non-interactive check via `kSecUseAuthenticationUIFail`), moved `keychain_status` and `keychain_import_legacy` onto async background threads so macOS Keychain can never deadlock the AppKit main thread or freeze the window into a blank translucent shell, hardened `NSGlassEffectView` z-ordering below `WKWebView`, and added a root React `ErrorBoundary`.
- **Direct HTML Internal Links, Citation Recovery & Jump-Back Button (`← Back to spot` / `⌘[`)**:
  - Preserved internal arXiv LaTeXML HTML links (`<a class="ltx_ref" href="#S3.F2">Fig. 2</a>`, tables, sections, equations) and exact element `id -> block` anchors (`Doc.anchors`) directly from HTML source.
  - Fixed broken unclosed LaTeXML `<figure>` floats (e.g. *Code Any Shape*, `arXiv:2612.11712` `<figure id="S5.tab1">`) that accidentally wrapped later sections, the entire `References` list, and Appendices inside `<figure>`.
  - Added automatic cross-reference indexing & clickable jump links for `Fig. N` / `그림 N`, `Table N` / `표 N`, `Sec. N` / `N절` / `Appendix A`, and `Eq. (N)` / `식 (N)` on already-cached papers and PDFs too, plus fixed PDF reference parsing (`pdf.rs`) and merged/fake-heading reference recovery (`references.ts`).
  - Added a stateful floating **`← Back to spot`** button (`⌘[` / `⌥←`) that turns on after clicking any in-paper citation or cross-reference link, remembers the exact pre-jump reading position, smoothly returns there when clicked, and immediately turns off and clears the saved position.
- **Reader & App Performance Overhaul**:
  - Isolated `EdgeToc` into its own `memo` component with a throttled binary-search heading tracker so scrolling or hovering the TOC never re-renders the 400+ paper blocks.
  - Replaced full-document `<style>` CSSOM mutation on sentence hover with O(1) `.s-hover` class toggling on the 1–2 matched elements.
  - Debounced `readPos` (`elementsFromPoint`) and `localStorage` scroll persistence to `250ms` after scrolling settles (zero forced layout thrashing during 60–120fps scrolling).
  - Added bounded `WeakMap` caches to `inline()` and `linkCitationsInHtml()` with fast keyword pre-guards, stabilized `BlockView` callbacks, removed redundant CSS `backdrop-filter` blur on macOS `.side` (already blurred natively by `NSGlassEffectView`), and added CSS `contain: layout style` per paper block.

## 0.9.7
- **Native macOS Translucent Window Backdrop + Restored Clean UI**:
  - Upgraded the behind-window backdrop to Apple's native **`NSGlassEffectView`** on macOS 26+ (with automatic `NSVisualEffectView` fallback on older macOS) and synced `NSWindow.appearance` live with Light/Dark mode so the left sidebar and top tab bar render with cleaner, deeper translucency.
  - Restored the clean original flat minimalist design for buttons, cards, inputs, modals, segmented toggles, and the custom React floating bottom reader dock while keeping all functional improvements and layout fixes.
- **Clickable Paper Hyperlinks & Auto-Linked URLs**:
  - Preserved external `<a href="https://...">` hyperlinks during arXiv LaTeXML parsing as Markdown links (`[label](url)`), added automatic rendering of both Markdown links and bare `http(s)://` URLs across paragraphs, tables, captions, and references (including already-cached papers), and routed clicks safely to the system default browser via `open_external_url`.
- **Restored Popover & Model Dropdown Legibility**: restored crisp `96%` opacity on `--glass-popover` so the top-bar Model selector dropdown (`.quick-model-menu`), agent picker, refresh/cite menus, and modals remain sharp and readable without underlying text bleeding through.
- **Icon-First Compact Controls**: upgraded repetitive text buttons in the Zotero library toolbar (Search, Filter, Detailed/Compact density toggle, Refresh, per-paper Re-sync, `.bib` export), right Annotations sidebar (Sync, Copy/Download `.md`, card Locate/Edit/Delete), and Settings (`Light/Dark`, Backup, Diagnostics, Shortcuts, Wizard) with crisp inline icons while keeping text labels where clarity matters.

## 0.9.6
- **Comprehensive Liquid Glass UI Polish**: unified all modals (`Settings`, `Onboarding`, `Shortcuts`, `Command Palette`, `Compare`, `Glossary`, `Add to Zotero`, `Edit Paper`), cards, tabs, toolbar pills, and dropdown menus under a cohesive macOS Liquid Glass visual system with specular highlights and crisp light/dark contrast.
- **Settings & Right Sidebar Layout Overhaul**: organized `Settings → General` into three clean groups (`Reading & display`, `Security & data`, `App & help`) with properly aligned non-wrapping buttons and controls, redesigned the right Annotations sidebar header into a clean 3-tier layout (Header + Liquid Glass Tabs + dedicated `+ Note` / `.md` export toolbar), and unified **Reasoning Effort** pickers (both Settings and top-bar Model dropdown) into single-row Liquid Glass segmented toggle bars matching the bottom dock.
- **Fixed 12 Undefined CSS Variables & Style Conflicts**: resolved broken `--err`, `--ink`, and `--soft` variable references across Settings, Diagnostics, Onboarding, Shortcuts, Compare, Glossary, and the `⌘Z` undo toast, and removed stale duplicate CSS overrides.
- **Performance & Memory Optimizations**:
  - Split initial JS bundle via `React.lazy` (lazy-loading Settings, PDF Viewer, Roadmap, AI Chat, Command Palette, Compare, Glossary, Onboarding, and Shortcuts) plus separate `react`, `katex`, and `tauri` vendor chunks.
  - Upgraded `Reader` block memoization (`TrSlice`) with per-block annotation & bookmark equality checks so highlighting, undoing, or bookmarking only re-renders the single modified paragraph instead of the entire paper.
  - Bounded the KaTeX render cache (4,000 entries) and Zotero in-memory collection cache (40 entries), and cleaned up lingering React timers on unmount.
- **Bug Fixes & Rust Hygiene**:
  - Fixed **`⌘Z` Annotation Undo** failing after Zotero auto-sync rewrote `local-...` IDs to Zotero item keys (added fingerprint matching, backend ID refresh, `600ms` sync debounce, and mutation-sequence race guard).
  - Fixed **Tab-Switch Translation Polling Race** so in-flight status responses from a previous tab can never overwrite the newly active paper.
  - Fixed **Clear Zotero Cache** in Storage Manager not clearing `readdikulus.zotero.*` localStorage keys or the in-memory Zotero cache.
  - Resolved all actionable `cargo clippy` warnings across `keychain.rs`, `library.rs`, `pdfkit.rs`, `pdfmap.rs`, `storage.rs`, `layout.rs`, and `zotero.rs`, and removed unused dead code (`ModelButton`, `sliceTr`).

## 0.9.5
- Fixed giant decorative link icons (e.g. GitHub, HuggingFace, ModelScope, Qwen badges in arXiv header tables) rendering like full-width figures: LaTeXML parsing now tags small/badge icons (`⟦ICON:...⟧`) and the reader dynamically detects link-icon tables (including already-cached papers) to display crisp `20px` inline icons next to URLs.
- **macOS Keychain Credential Storage (`v0.9.0`)**: migrated LLM API keys, Zotero API keys, and WebDAV passwords from plaintext JSON files to native macOS Keychain (`Security.framework`, service `app.readdikulus.desktop`) with readback-verified lossless migration and a live Keychain status badge in `Settings → General`.
- **First-Run Onboarding Wizard (`v0.9.0`)**: added a 3-step setup wizard (AI CLI auto-detection → optional Zotero connection → language/theme/TOC preferences) that opens automatically for fresh installs and can be re-run anytime from `Settings → General → Setup wizard`.
- **Large AI Library Virtualization, Backup & Diagnostics (`v0.9.0`)**: added virtualized scroll windowing in `ZoteroLibrary` for smooth 60fps browsing of 5,000+ paper collections, non-secret JSON **Settings Backup & Restore** (`Export JSON` / `Import JSON`), and a secret-free Markdown **Diagnostics Report** (`Copy report` / `Save .md`).
- **Identity Formalization & UX Polish (`v0.9.5`)**: formally migrated the macOS Bundle ID from `dev.rlaope.openpaper` to `app.readdikulus.desktop` with lossless copy-with-backup migration of both `~/Library/Application Support/` and WKWebView `~/Library/WebKit/` (`localStorage`), switched the self-updater channel to `readdikulus/readdikulus`, added a frosted **Keyboard Shortcuts Cheatsheet (`⌘/`)**, added **`⌘Z` Annotation Undo** (reverts recent highlight/underline creation, edits, or deletions with automatic Zotero sync), and upgraded the error banner with contextual recovery actions (`Retry`, `Re-fetch original paper`, `Model settings`, `Zotero settings`, `Diagnostics`, `Dismiss`).

## 0.8.7
- Moved the floating **Translation Progress Popup** to the top-right corner (automatically shifting left when the right sidebar is open).
- Added an **Info** tab (`Highlights | Notes | Info`) in the right sidebar so you can view and edit Zotero metadata (title, short title, authors, year, venue, DOI, URL, tags, and collapsible collections) or save an unlinked paper to Zotero without leaving the reader.
- Fixed **Duplicate Merge** wiping translations and lingering in the Duplicates view: added a dedicated `zotero_merge_duplicates` command that migrates all local translations, summaries, roadmaps, glossaries, annotations, and child notes into the primary item before trashing duplicates, prunes `zotero_index` immediately, detects trashed items via `/items/trash?since=` in delta sync, and added a **Refresh** button to the Duplicates view.
- Added a **Collapsible Collection Picker** (folded sub-collections by default, auto-expanding selected branches) in Paper Info Edit, the right-sidebar Info tab, and a new **Add to Zotero** collection selection dialog when adding arXiv papers or PDFs.
- Fixed **Add to Zotero** creating duplicate entries on WebDAV retries (reuses matching existing Zotero item & attachment key), enriched added arXiv/PDF items with full Zotero-parity metadata (authors, abstract, exact date, DOI, shortTitle, venue/Crossref enrichment, and arXiv subject category tags), and wrote uploaded PDFs directly into local `~/Zotero/storage/<KEY>/<filename>` when configured so Zotero Desktop opens them immediately without "File Not Found".
- Overhauled **Edge TOC**: fixed subsubsection (`h4` / `3.1.1`) nesting under subsections, added an **Edge TOC depth** setting (`Section | Subsection | Subsubsection`) in `Settings → General`, bounded rail height safely away from top/bottom overlays, and added hover-edge auto-scrolling with dynamic top/bottom alpha fade masks.
- Moved Markdown study note export (`Copy .md` / `↓ .md`) into the right sidebar and added **Open on arXiv** & **Copy arXiv/paper link** to the bottom Citation popover.
- Fixed highlights and underlines breaking inline Markdown formatting (`**bold**`, `*italic*`, `` `code` ``) by rendering HTML/KaTeX first and injecting nested `<mark>` nodes onto DOM text nodes.

## 0.8.6
- Added **Re-fetch original paper** (`↻ ▾` Refresh menu) to re-download and re-parse a paper completely fresh from its source (arXiv HTML/PDF or Zotero PDF), automatically syncing annotations with Zotero first before both **Reload components** and **Re-fetch original paper** so no highlights or notes are lost.
- Fixed raw BibTeX citekeys remaining unlinked (including full-URL `href="...#bib..."` anchors, year-less CamelCase keys like `[DeepMVS]`, 2-digit year keys like `[replica19arxiv]`, and extended numeric keys like `[GOMEZ2025130038]`), and added automatic PDF **References** rescue when arXiv LaTeXML omits `\bibliography`.

## 0.8.5
- Added **Global Full-Text Search & Command Palette (`⌘K`)** searching across downloaded paper titles, original English passages, translations, highlights/comments, Markdown child notes, Zotero library items, and quick commands, with direct jump-to-passage scrolling.
- Added **Multi-Paper Comparison AI Survey**: select 2–6 papers in the Zotero library batch bar and click **Compare with AI** to stream a structured cross-paper comparison grounded in local full text, highlights, and study notes, with follow-up Q&A and `.md` export.
- Added **Per-Paper Translation Glossary & Smart Retry**: auto-extract or manually lock consistent translations for recurring technical terms (`↻ ▾ → Paper glossary…`), automatic exponential-backoff retries on transient rate-limit/network failures, and 1-click single-paragraph translation retry.
- Added **Research Study Note Export (`.md`)** from the reader Citation popover and Annotations drawer — outputs Obsidian/Notion-ready Markdown with YAML frontmatter, Markdown child notes, and paired Original + Translated highlights & comments.

## 0.8.0
- Added **Native PDF Direct Highlights/Underlines** in the embedded macOS `PDFView`: select text directly in the original PDF and apply 5-color highlights or underlines that render live as native `PDFAnnotation` overlays and sync bidirectionally with Zotero.
- Added **Zotero Rich Child Notes** (`Highlights | Notes` tabs in the Annotations drawer): author long-form Markdown reading notes with Write/Preview modes and bidirectional Markdown ↔ HTML sync with Zotero child note items (`itemType: note`).
- Added **Browser One-Click Capture** (`readdikulus://add?url=...` macOS URL scheme), a 1-click **Bookmarklet**, and a built-in **Chrome / Arc / Brave Manifest V3 Extension** generator inside `Settings → Zotero`.
- Upgraded Zotero library sync to disk-persisted **Incremental Delta Sync (`since=<version>`)** supporting 5,000+ papers without full re-downloads, plus **`HTTP 412` Sync Conflict Detection & Resolution** (`Keep Zotero version` vs. `Overwrite with mine`) when editing paper metadata.

## 0.7.2
- Restored the search box icon button to submit regular arXiv / ID / URL searches and added a dedicated **AI Survey** button (featuring the active model's brand logo) right beneath the sidebar search box.

## 0.7.1
- Added automatic macOS `PDFKit` figure-crop recovery for arXiv HTML papers where LaTeXML drops `\includegraphics` inside `<figure>` tables (such as DPT Figures 2, 3, and A3), rendering crisp trimmed figures directly from the paper's PDF.
- Moved paper citation copy (`BibTeX`, `APA`, `IEEE`, `Chicago`, `MLA`) and `Open on arXiv` out of the `↻` Refresh menu into a dedicated Citation button on the bottom reader dock.

## 0.7.0
- Fixed arXiv HTML image-comparison tables (such as DPT Figure 2 where `<figure>` lays out `<img>` subfigures inside `<table class="ltx_tabular">`) by preserving table-cell images as embedded offline data URIs and rendering clickable lightbox-zoomable thumbnails inside the table grid.
- Fixed the blank OpenGateway button on macOS and redesigned Model settings to use clean frosted **Agent** and **Service** dropdowns (grouped into CLI Agents and API Providers) instead of a button grid.
- Added multi-select (`⌘`-click, `⇧`-click, checkboxes) with a floating Liquid Glass **Batch Action Bar** (collection add/move/remove, batch tag add/remove, batch citation copy / `.bib` export, and batch delete) plus **Drag-and-Drop** of single or multiple papers onto any sidebar collection or Trash.
- Added Zotero-replacement organization views: **Unfiled items**, **Duplicate items** (auto-grouped by DOI, arXiv ID, or normalized title with 1-click **Merge**), **Saved searches** (query, year range, read status, tags, and collection filters), and a collapsible sidebar **Tag Manager** with color tag badges, batch tag rename, and batch tag delete.
- Added multi-style **Citation Copy** (`BibTeX`, `APA`, `IEEE`, `Chicago`, `MLA`) with customizable Better BibTeX-style citekeys (`authorYearTitle`, `author_year`, `zotero`), native **`.bib` file export** for collections or selections, and quick citation style copy inside the Reader's `↻` popover.
- Added a persistent **Offline Edit Queue** that queues failed metadata, tag, collection, and delete edits while offline and automatically syncs them when connectivity returns (with a live `Pending sync` indicator and manual `Sync now` control).

## 0.6.0
- Embedded Apple's native macOS `PDFKit` (`PDFView`) directly inside the reader window for the `PDF` view (vector rendering, native text selection/copy, trackpad pinch-zoom, zoom controls, automatic modal/overlay hiding, and `Open in Preview`).
- Preserved basic arXiv HTML inline formatting (`**bold**`, `*italic*`, `` `code` ``, and run-in paragraph headings like `ltx_font_bold` / `ltx_title_runin`) across both original and translated columns.
- Redesigned the bottom reader dock into a slim Liquid Glass pill with a `↻` Refresh popover (**Reload components** keeping translations vs. **Retranslate with current model** auto-reloading components first + `Open on arXiv`), moved **Summarize** into the morphed AI bar, and moved **Swap columns (`⇄`)** into the reader column header.
- Fixed overlapping highlights & underlines via interval-splitting nested marks, added overlapping layer switching, instant **Highlight ↔ Underline** toggle, color swatch editing, and `Backspace`/`Delete` deletion inside the annotation click popover (double-click opens the Notes sidebar).
- Added a Notion-style floating **Edge TOC Minimap** with live active-section tracking and local per-paper **multi-bookmark pins** (stored independently of Zotero; reopening a paper jumps straight to the most recently pinned bookmark).
- Replaced the sidebar logo mark with an inverted accent-and-white version of the Readdikulus paper + sleek simplified Elder Wand icon, added generous 4-side margins to the app icon, redesigned the sidebar top search box (icon-only AI search inside right edge) and balanced footer (`Settings` left / `+ PDF` right), and removed redundant Roadmap header buttons.
- Audited and optimized performance (removed unused PDF PNG-rasterization code/frameworks, coalesced/deduplicated native `PDFView` frame IPC, and eliminated redundant reader mouseover layout reads).

## 0.5.1
- Fixed paper opening failures across Zotero, WebDAV, and PDFs (multi-attachment fallback, `linked_file`/`linked_url` support, non-UTF-8 & `__MACOSX` ZIP handling, panic-safe layout fallback, lenient short-line PDF recovery, and arXiv/DOI/URL/title fallback chain).
- Added `Body | Roadmap | PDF` segmented toggle to the bottom dock with a native macOS `PDFKit` original PDF viewer and automatic disabling of reader-only tools outside Body view.
- Added a one-click Refresh (`↻`) icon button in the bottom dock to retranslate with the currently selected model (or rebuild Roadmap / reload PDF).
- Moved the Notes drawer toggle to the top-right bar next to the model selector, fixed its sticky top alignment, and stopped it from auto-opening when a paper loads.
- Converted BibTeX-tag and numeric citations into clean clickable `[N]` links that smoothly scroll to the bottom reference with a 1-second fade-in/out highlight.
- Added KaTeX math sanitization for LaTeXML `\color[rgb]`, `\definecolor`, and `\pgfsys@...` macros while preserving author colors.
- Stabilized paired sentence hover emphasis (removed reflow/animation and line-gap flicker) and refined the bottom dock into clearer refractive Liquid Glass with balanced height and compact horizontal spacing.
- Added delete-scope choices for papers (remove from current collection vs. move to Trash) and collections (delete collection only vs. move all papers including nested sub-collections to Trash).
- Added `⌘,` shortcut for Settings, redesigned the minimalist Elder Wand + Paper app icon and sidebar wand mark, and cleaned up the workspace to a macOS-only `readdikulus/` codebase.

## 0.5.0
- Rebranded to **Readdikulus** with custom `#013377` / `#5294f2` accent palette, Consolas brand typography, and OpenPaper attribution in Settings → General.
- Replaced yellow paired-sentence hover background with accent-colored text emphasis so hover sync stays distinct from study highlights.
- Packaged the first standalone macOS `.app` and `.dmg` release bundle.

## 0.4.0
- Added collapsible nested Zotero sub-collections with inline create, sub-collection, rename, and delete controls.
- Added Zotero `shortTitle` support (shown after paper titles and searchable via full-metadata `qmode=everything`), Compact/Detailed library view toggle, inline item/tag/collection editing, and Zotero Trash management (restore, delete permanently, empty trash).
- Added automatic PDF bibliographic metadata retrieval (DOI → Crossref, arXiv ID → arXiv API, Title → Crossref) on PDF upload.
- Redesigned the text-selection annotation popup with 5-color highlight and 5-color underline modes.

## 0.3.0
- Added multi-tab reading (`⌘T`, `⌘W`, `⌘1–9`, `⌘`-click) with a floating bottom-center Liquid Glass reader dock and morphing AI Q&A bar.
- Unified CLI backends (`Claude CLI`, `Codex CLI`, `Antigravity CLI`), separated Model and Reasoning Effort controls, and replaced generic AI icons with active model brand logos.
- Added native macOS behind-window vibrancy (`NSVisualEffectView`), consolidated sidebar utilities into a 4-tab macOS Settings modal (`General`, `Model`, `Zotero`, `Storage & Cache`), and added per-category disk/cache cleanup including figure cache clearing with automatic background restoration.

## 0.2.0
- Made the Zotero collections tree and library the primary sidebar and main view; removed the redundant local tab and routed PDF and arXiv imports directly into Zotero.
- Added native macOS `PDFKit` fallback for difficult publisher PDFs, improved two-column layout recovery, added a compact figure gallery with lightbox zoom, and sped up library/paper loading with gzip, 304 caching, and parallel requests.
- Replaced the top-right progress bar with a live bottom-right floating translation progress dock that starts immediately when opening a paper.

## 0.1.0
- Forked from [OpenPaper](https://github.com/sionic-ai/openpaper) for macOS.
- Added Gemini API and Antigravity CLI model support alongside Claude CLI, Codex CLI, and OpenAI-compatible endpoints.
- Added Zotero Web API v3 integration with local `~/Zotero/storage` and WebDAV (`.zip` + `.prop`) PDF support.
- Added Zotero-compatible highlights, underlines, and margin notes with PDF coordinate mapping (`PdfMap`) and bidirectional sync.

## Temporarily Disabled (Parked Features)
_Implemented in codebase and preserved intact; gated behind `ENABLE_RESEARCH_WORKSPACES = false` in `src/features.ts` (hidden from Activity Rail, Command Palette, and `Settings → Agent prompts`). Flip to `true` to re-enable._
- **Literature Matrix (`MatrixView.tsx` · `matrix_extract.md`)**: Persistent multi-matrix CRUD workspace (`Table | Cards` view, grounded evidence jumps, schema presets, AI column extraction, Markdown/LaTeX/CSV export).
- **Universal Research Notebook / Synthesis Notes (`SynthesisView.tsx` · `synthesis.md`)**: Multi-template research note editor (blank memo, single-paper deep analysis, conference peer review, cross-paper synthesis, research idea) with clickable `[[paperId|anchor]]` backlinks, highlight insertion, and AI claim verification.
- **Experiment Lab (`ExperimentView.tsx` · `experiment_plan.md`)**: Standalone experiment analysis, reproduction guide, and comparison planning workspace with claim verification and extracted GitHub/Hugging Face resource badges.
