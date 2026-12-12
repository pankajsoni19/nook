# Changelog

Release notes for Nook, newest first. Upgrade steps for each release are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.60.1 — 2026-12-12

Back to Threads, Mentions or Search in Messages now returns you to your place even past the first page, and the search pause counts down the seconds until you can search again.

**Messages**

- **Back finds your place past the first page.** Going Back to Threads, Mentions or Search after scrolling far down now returns you to your place even past the first page: it loads the pages in between, and stops as soon as you scroll or tap yourself.

**Search**

- **The search pause counts down.** After a search of yours ran too long, the notice in the command palette, the Notes search page, Files and **Link to work** now counts the seconds left and then says "You can search again now." Screen readers hear it when it shows and when it ends, not every second.
- For API clients: in a search across all apps (`scope=all`), a section refused because of your own pause now also carries `retryAfter`, the seconds left to wait.

**Fixed in the release itself**

- The docs site's "What's new" label still said v0.59.0 in v0.60.0, which made one docs test fail on the v0.60.0 commit; corrected here.

**Known issues**

- The scroll restore fix and the search countdown had no independent review.
- The countdown was checked in a browser with an intercepted response, not a real server pause; the Notes search page and **Link to work** notices are covered by unit tests only.
- In the command palette, when the whole search request is refused, the notice still says "Searching too quickly…" with no countdown.
- A draft's title is still saved as the note's stored title. Readers have been shown only the published title since v0.59.0; removing the draft title at the source needs a migration and is planned as its own change.
- The changes were not tried on real phones.
- The search residual from v0.57.2 still applies: under a deliberate attack by several accounts working together, some ordinary searches are refused as busy.
- The Litestream restore process (restore drill and `restore --from litestream`) still receives the server's whole environment.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.56.0 or earlier, read *Upgrading to 0.57.0* first. Pull, rebuild with `APP_VERSION=0.60.1`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0601).

## v0.60.0 — 2026-12-12

Back and Forward in Messages return you to where you were in Threads, Mentions, Search and the pins, the formatting row fits a phone, note comment counts cover every thread, and a calendar event ending at midnight no longer shows "Until 00:00" on its last day.

**Messages**

- **Back finds your place in Threads, Mentions, Search and the pins.** Going Back (or Forward) to one of these lists brings it back where you left it, instead of at the top; opening one afresh still starts at the top.
- **The formatting row fits a phone.** In a narrow message box (on a phone, in the thread pane, or editing a message there) the **Aa** row is two lines of five buttons instead of one row that scrolled sideways, so bold, italic, strikethrough, code, link, both lists, quote and code block are all in view.

**Notes**

- **Comment counts cover every thread.** The Open and Resolved counts in a note's comments cover every thread of the note, not only the newest 500.
- **Easier taps in note comments on phones.** @mentions and Reply are easier to tap, and the note's ⋯ menu entries are full-size taps.
- **Menus show their whole hint.** Menus with hints, such as the Access level menu, show each hint in full: a long one wraps to a second line instead of being cut.
- A file referenced only by a note's draft cannot be fetched by a reader. This was checked for this release and needed no change; a test now covers it.

**Calendar**

- **No "Until 00:00" on a whole day.** In the month view, an event that runs over several days and ends at midnight no longer shows "Until 00:00" on its last day, which it covers whole.

**Known issues**

- The Messages changes in this release had no second review.
- Returning to your place in a list was followed in a browser for Threads and Search only, and it returns you to a place within the list's first page only.
- The calendar fix is covered by tests but was not checked in a browser.
- The phone changes were tried in Chrome's phone emulation only, not on real phones.
- A draft's title is still saved as the note's stored title. Readers have been shown only the published title since v0.59.0; removing the draft title at the source needs a migration and is planned as its own change.
- The search residual from v0.57.2 still applies: under a deliberate attack by several accounts working together, some ordinary searches are refused as busy.
- The Litestream restore process (restore drill and `restore --from litestream`) still receives the server's whole environment.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.56.0 or earlier, read *Upgrading to 0.57.0* first. Pull, rebuild with `APP_VERSION=0.60.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0600).

## v0.59.0 — 2026-12-12

People who can only view or comment on a note no longer see its draft's title or a note that was never published, the message box on phones gives your text the full width, files show on Threads cards and in Mentions, and bookings offer lengths up to 8 hours.

**Notes**

- **Readers no longer see "Draft saved".** On a note shared with you to view or comment, the header showed "Draft saved" whenever the owner had unpublished changes, which told you a draft existed. It now shows the published version you are reading; only the owner and editors see that a draft is waiting.
- **Readers see a note's published title and time, never the draft's.** When the owner or an editor was working on a draft, people who can only view or comment saw the draft's new title and its last-saved time in the notes list, on the note, in search, in collection links and in other places that name the note, while the text was still the published version. Everywhere now shows them the published title and the time it was published, and lists shared with them keep their order while someone edits a draft.
- **A note that was never published is hidden from readers.** A note still in its first draft no longer appears in a shared folder's list, search, or counts for people who cannot edit it, and opening its link says "Note not found", the same as for a note you cannot see. It appears for them once it is published. The owner and editors see it as before.
- **The @ list in note comments no longer covers the Comment button.** Typing @ in a note's comment or reply box opened the list of people over the box's Comment, Reply and attach buttons. The list now opens above the line you are typing on (or, with no room there, below the buttons), on phones and computers.

**Messages**

- **Text files have their own kind.** `.txt`, `.md`, `.rtf`, `.log` and similar files are now **Text**, with their own icon and filter; **Document** is for Word, OpenDocument and Pages files.
- **The message box on phones.** When the box is narrow (a phone, the thread pane), attach, formatting and emoji sit on a row under the text with Send on the right, so the text gets the full width. Wide boxes are unchanged.
- **Pasted `@channel` asks first.** Pasting a message that already holds the channel mention asks the same "Notify all N people?" question as picking `@channel` from the list.
- **Quick replies ask before `@channel` too.** A reply typed on a Threads card that mentions `@channel` in a large conversation asks "Notify all N people?" first, as the message box does; Cancel keeps your text.
- **Links can't hide mentions.** An `@` in front of a link no longer turns the link's text into a mention, and `@channel` inside a link's text no longer asks to notify everyone (it never notified anyone).
- **A mention inside a link is not a mention.** An `@name` written inside a link's text stays part of the link: nobody is notified and no chip is drawn.
- A thread address that is not a real thread id says **This thread is not available** at once.
- An archived channel's intro no longer shows the `#` box or invites you to post.
- Screen readers say a file's name once on its row; its button is read as **Download**.
- Agent names on Threads cards at phone width are shown in full, with "run by" on its own line.
- Messages loads a little less code up front: card rendering and menu lists load as their own parts, before they are needed and without moving anything on screen.
- **Forwarding asks before `@channel` too.** A message added to a forward that holds the stored `@channel` of a large conversation asks "Notify all N people?" before it is sent; Cancel keeps the dialog and your message. If that conversation can't be checked, it still asks ("Notify everyone in #name?") instead of sending, and so does a quick reply on a Threads card.
- On Threads cards, in Mentions and in search results, a long first file name no longer hides the "+N more" count.
- **Files on Threads cards and in Mentions.** A message with files shows them in one line (kind icon, first name, "+2 more"); a message that is only a file no longer shows as an empty row.
- **When part of Messages can't load.** If the edit box's code fails, the edit stays in place with the notice inside it, Retry has the focus, Escape closes the edit, and a working Retry brings the box back with what you typed. The `@` list's notice sits directly above the message box instead of floating over the conversation.
- If the code for cards is slow to arrive, the conversation shows after about 1.5 seconds and the card fills in; a menu opened from the keyboard before its list arrived shows "Loading…" and Escape closes it.
- On a phone, the attach menu opens on the screen again (it opened off its left edge in the narrow message box).

**Bookings**

- **The Bookings header fits on a phone.** At phone width the header was wider than the screen: the title was cut short and the ⋯ menu was half off the edge. "New booking type" is now a + button on phones (its name and tooltip stay "New booking type"), so the title and the menu fit.
- **"Book another time" on the confirmation.** After booking, the confirmation page has a **Book another time** button that opens the times again. Reloading the page there shows the times, not the earlier confirmation.
- **Late times that end the next day are marked.** In the list of times (the public booking page, rescheduling, and booking a time in the app), a time whose call ends after midnight shows a small "+1", and a screen reader hears when it ends ("23:30, ends Tuesday 00:30"). The **Move to …** button names the end too when it is on the next day.
- **Longer booking lengths.** A booking type can now offer 2½, 3, 4, 6 or 8 hours as well as the usual lengths up to 2 hours. A length set some other way (through the API or the assistant) now shows in the editor as its own choice.
- **Booking notifications say when.** The notifications for a new, pending, rescheduled or cancelled booking now end with the start in your time zone, for example "New booking: Intro call with Ana Silva · Tue 3 Mar, 09:30", and the end too when it is on the next day.
- **Reloading the booking form keeps the length you chose.** On a booking type with several lengths (for example 30 minutes or 1 hour), choosing 1 hour, picking a time and then reloading the page (or going Back and Forward after a reload) brought the form back with the first length, so it would have booked 30 minutes. The page now remembers the length with the time and the time zone. A damaged or unexpected saved page state now opens the time picker instead of failing.
- **Older date overrides that end at 23:59 now run to midnight.** Before v0.58.0 the date override form saved "to midnight" as 23:59, so those evenings lost their last times and could never continue past midnight. A date override ending at exactly 23:59 now means the end of the day everywhere (the public page, your own views, rescheduling, the MCP tools) and is shown as 24:00; nothing needs saving again. This also applies to an override sent through the API with an end of 23:59.

**Sidebar**

- **The ☰ dot on phones shows unread messages too.** The dot on the menu button lit only for the Inbox and Notifications; unread Messages showed only once you opened the menu, and were checked only while it was open. The unread count is now checked with the menu closed too (as often as before, and not while the tab is in the background), and the dot lights whenever an app in the menu shows a badge.

**Timer and Bin**

- **Easier to tap: the timer's Stop button and the Bin's buttons.** On a phone the running timer's Stop and Pause buttons now take a full-size tap area while the timer looks the same, and the Bin's Restore and Delete forever buttons have the same side spacing as the app's other buttons.

**Forms**

- **Form search through an API key limited to some forms finds all of them.** The assistant's form search with a key that may see only chosen forms could return fewer of them than match, or none, when many other forms matched too. It now searches only the forms the key may see, so the limit counts those.

**Reports**

- **Table search keeps to the search time limit.** Searching a data source's tables (the Schema browser, and the assistant while it writes or edits a report or answers in chat) now runs in the search helper processes like every other search. A search that runs too long is stopped with "This search took too long and was stopped. Try more specific words.", and the assistant is told the same instead of a generic failure. Results are unchanged; tables that rank exactly equal now always come back in the same order.

**Search**

- **Searching your chats keeps the newest ones.** When more than 500 of your chats matched a search, which 500 were kept was left to chance (in practice the oldest). The newest are now kept, pinned ones first, and chats in the Bin no longer take up room.
- **Stricter checks on search queries.** The background search helpers now refuse any query that could change data before it reaches the database, which already only allowed reading.

**Back and Forward**

- **The keyboard shortcuts sheet and Customize sidebar close on Back.** With either open, the browser's Back (or a phone's back gesture) closes the sheet and keeps you on the page; Forward opens it again. Closing it with × or Escape leaves nothing extra in the history.
- **Back closes the emoji, mention and / lists while you write.** In a note, a card description or a comment, Back with the `:` emoji list, the @ list or the / menu open now closes just the list and keeps you on the page with what you typed; the next Back leaves the page as before. After picking from a list, one Back leaves the page.

**Behaviour changes**

- A viewer or commenter invited to a note before its first publish gets no "shared with you" mail, either then or when the note is published.
- The notes list breaks ties between notes with the same time by their id, so its order no longer changes between loads.
- A mention written inside a link's text no longer notifies anyone.

**Known issues**

- The last fixes in this release (to how access to notes is listed, and three fixes in Messages after their review) are covered by tests but had no second review.
- Not checked: whether a reader can fetch an attachment that is referenced only by a draft of a published note, and whether push notification payloads and the S3 storage mode can still carry a draft's title.
- The phone changes were tried in Chrome's phone emulation only, not on real phones (on-screen keyboard, Android's back button).
- Co-hosts in another time zone get the time in booking notifications in the main host's time zone.
- The search residual from v0.57.2 still applies: under a deliberate attack by several accounts working together, some ordinary searches are refused as busy.
- The Litestream restore process (restore drill and `restore --from litestream`) still receives the server's whole environment.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.56.0 or earlier, read *Upgrading to 0.57.0* first. Pull, rebuild with `APP_VERSION=0.59.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0590).

## v0.58.0 — 2026-12-11

A booking can now run past midnight, the end of a late call shows its own date, and files in Messages show an icon for their type.

**Bookings**

- **Late calls can run past midnight.** When a day's hours end at 24:00 and the next day's hours start at 00:00 (in the host's time zone, after date overrides on both days), the two join: on an all-day schedule a 60-minute call at 23:30 is now offered and can be booked. If the next day is a day off, or its hours start later than midnight, no time crosses midnight. Schedules that do not reach midnight offer exactly the times they did before (checked against the old slot function over more than 50,000 slots).
- **One rule everywhere.** A time past midnight is listed under the day it starts; minimum notice, **Book up to** and daily limits count that start day, and the next day's bookings and busy times must be free. The public page, the host's views, rescheduling and the MCP tools offer the same times.
- **The end shows its own date.** Wherever a booking's end is shown (emails, the confirmation page, the booking form, your list and the booking's page), an end on a later date shows that date, for example "Mon, 14 Dec 2026, 23:30 – Tue, 15 Dec 2026, 00:30".
- **Date overrides can run to midnight.** Setting a date override's end to 23:59 now saves it as midnight, as weekly hours already did, so an override evening can join the next day. Overrides you saved before keep the end they have; save one again to let it run to midnight.
- **Back and Forward on the booking page.** After choosing a time, Back returns to the times (on the day you picked) instead of leaving the page; after booking, Back returns to the times and Forward shows the confirmation again without booking twice. Back after reloading the confirmation reopens the times on the day you picked.
- **"Add to calendar" is readable again** on the public confirmation page (its label was the same colour as the button).
- **Times on the confirmation match the form.** The public confirmation and manage pages show the booking's time in your own language and clock (for example 11:30 PM) and in the time zone you chose, with the year and the zone.
- **The guest's own time** on your booking's page now names the guest's date when it differs from yours, and the guest's end when the call crosses the guest's midnight.
- On a day when clocks go back at midnight, a time that would end before midnight at the same clock time it started ("23:30–23:30") is no longer offered.

**Calendar**

- **Events across midnight.** On the month grid, a timed event that continues into the next day shows "Until 00:30" there instead of its start time, and the agenda shows both times ("23:30 → 00:30").
- **Two-digit hours.** Month chips in 24-hour time read "00:30", not "0:30".

**Messages**

- **An icon for each file's type.** Files other than images now show an icon for their type (PDF, document, spreadsheet, presentation, archive, audio, video, code, or a plain file) in messages, threads, pins, search results and the chips in the message box; a screen reader says the type before the name. Images still show the image itself, and no thumbnails are made. The icon is only a label: it never changes how a file is served or opened.

**Known issues**

- Date overrides stored before this release with an end of 23:59 are not converted: save the override again for that evening to run past midnight.
- A booking that ends exactly at 00:00, or that crosses only the reader's midnight (not the host's), now also shows its end date, including in search subtitles, dashboard rows and task-card descriptions.
- Not exercised: real mail delivery of the confirmation, outside calendar (ICS) feeds, and round-robin or collective types with times past midnight (they use the same slot rule per host).
- The fix-round changes to Bookings after its review were tested but not separately reviewed.
- The late time buttons on the booking page carry no "ends next day" hint (the form shows the end date once a time is picked).
- In Messages, documents and plain text share an icon, and the PDF icon is the one Files uses.
- The search residual from v0.57.2 still applies: under a deliberate attack by several accounts working together, some ordinary searches are refused as busy (about 1% with 2 attacking accounts, about 3.4% with 6, in the soak).
- The Litestream restore process (restore drill and `restore --from litestream`) still receives the server's whole environment.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.56.0 or earlier, read *Upgrading to 0.57.0* first. Pull, rebuild with `APP_VERSION=0.58.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0580).

## v0.57.2 — 2026-12-10

Search fixes on top of v0.57.1: search notices say what happened, a long search is no longer stopped for nothing by other people's quick searches, and backup jobs ignore stray settings files in the server's folder.

**Search**

- **A paused search says so honestly.** After one of your own searches took too long, search is paused for you for a short while. The notice now reads "Your last search took too long, so search is paused for you for about N seconds. Try more specific words." instead of "Too many searches are running. Try again in a moment." ⌘K and the Link work picker say the same.
- **Files: text search says why it stopped.** When a search of file text took too long, or search is paused for you, the Files page shows the server's message (use more specific words, or how long to wait) instead of only "Couldn't search file text.", and it no longer shows "Searching file text…" for several seconds before a pause it cannot wait out.
- **Search page: one notice when a search fails.** A failed search shows its message alone, without a banner above "No notes here", and the same message from the notes and files searches shows once instead of twice.
- **Long searches are no longer stopped for nothing.** When the server is busy, a long search by someone who searched a lot lately is stopped early only after another person's quick search has waited 0.4 s with no free search helper; before, two people's quick searches arriving in step could stop it almost every time.
- **For API users:** the `SEARCH_BUSY` answer gains a `reason` (`cooldown`, `own_limit` or `server_busy`) in HTTP answers, `scope=all` sections and MCP tool errors.

**Backups**

- **Backup jobs ignore a `bunfig.toml` in the server's folder.** A backup or restore drill started by the server runs with exactly the server's own environment: a `bunfig.toml` (and its preload) in the folder it starts from no longer changes it, and a `.env` there is still ignored, as before. A test now plants both and checks that the job sees neither.

**Tests**

- Three load-sensitive tests are steadier: the backup snapshot test waits for the writer's rows instead of a fixed time, the time-entry start test no longer depends on the local clock and a timed-out test no longer breaks the client tests after it, and the search fairness tests make a person heavy by searching instead of one timing in the test process.

**Review**

- The independent review that v0.57.0 lacked has now been done on the final rules for sharing search helpers and on the environment fix for helper processes. It found one medium issue (the early stop described above), fixed in this release.

**Known issues**

- Under a deliberate attack by several accounts working together, some ordinary searches are still refused as busy: in the soak, about 1% with 2 attacking accounts and about 3.4% with 6. Waits are much shorter than before (p95 about 0.35 s).
- The 0.4 s grace before a long search is stopped was tested and soaked but not separately reviewed.
- The Litestream restore process (restore drill and `restore --from litestream`) still receives the server's whole environment; a reduced one could not be verified without a `litestream` binary at hand, and is recorded for later.
- The seconds in the "search is paused for you" notice do not count down.
- Image previews in Messages load the original image; smaller thumbnails are not made yet.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.56.0 or earlier, read *Upgrading to 0.57.0* first. Pull, rebuild with `APP_VERSION=0.57.2`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0572).

## v0.57.1 — 2026-12-10

Fixes in Messages on top of v0.57.0: the phone emoji picker's search gets your keys, Back closes an open edit on a phone, late answers stay unread, and a part that fails to load no longer costs you what you typed.

**Messages**

- **Typing in the emoji picker on a phone searches it.** The full picker still opens on an emoji, so the on-screen keyboard stays down if you only tap one; letters typed on a keyboard go to its search, also those typed while it is still opening.
- **Back closes an open edit on a phone.** Back closes the edit box and keeps you in the conversation (Forward does not reopen it). Your unsaved words are kept for that message for the rest of the session: open **Edit** on it again and they are there, until you save or cancel (Escape cancels). Wide screens are unchanged.
- **An answer that arrives just as you leave a thread stays unread.** A reply that was on screen for under a second is not marked read, so an agent's answer that finished in the moment after the thread was shown is no longer marked read without being seen.
- **The agent limit note reads the same for the same situation.** Any wait up to 90 seconds now says "Try again in about a minute." instead of sometimes "about 2 minutes".
- **The Threads number no longer drops twice** when you come back to Messages with the browser's Back after reading a thread (a page the browser restores from its back/forward cache).
- **A part that cannot load keeps your text.** The @ list and file uploads now load their parts in the background, and nothing you type while they load is lost. If a part cannot load (offline, or an old tab after an update), the message box keeps the cursor and your text: the @ list shows "This part couldn't load." with **Retry**, and Enter sends what you typed.
- **A file pasted while uploads get ready stays where you pasted it.** It is sent with the message you were writing (Send waits for it), never in the next conversation.
- **Messages loads a little less code up front** (its main part is 58.94 KB compressed, under its 60 KB budget).

**Known issues**

- The search residual from v0.57.0 still applies: under a deliberate attack by several accounts working together, some ordinary searches can be refused with "Too many searches are running" while the attack lasts.
- Image previews in Messages load the original image; smaller thumbnails are not made yet.
- At phone width, the "This part couldn't load." notice floats over the timeline instead of sitting above the message box.
- If the edit box itself cannot load, its notice (with **Retry**) shows in place of the edit, but the cursor is left on the page instead of returning to the message box, and Escape does not close the edit.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.56.0 or earlier, read *Upgrading to 0.57.0* first. Pull, rebuild with `APP_VERSION=0.57.1`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0571).

## v0.57.0 — 2026-12-10

One expensive search can no longer freeze Nook for everyone, Back and Forward close what is open before leaving the page, and an unposted card comment waits for you.

**Back and Forward, drafts, and the phone menu**

- **Back from an open file closes it.** In Files, Back after opening a file (from the list or from "In file text") now returns to the list as you left it, with the same folder, search text and scroll position, instead of leaving the preview open; Forward opens the file again.
- **Back closes the phone menu and the search box, and nothing else.** With the menu (☰) or ⌘K open, Back now closes it and keeps the page you were on, instead of also going back a page; Forward opens it again. Closing it with Escape, Cancel or a tap outside leaves nothing extra in the history, and after you pick a result, Back returns to the page you searched from.
- **Search from the phone menu is ready to type.** Tapping Search in the menu now puts the cursor in the search box, and closing the search puts it back on the menu button, never nowhere. On a computer, closing ⌘K returns you to where you were.
- **Reloading with the menu, the search or a sheet open no longer leaves a dead Back.** After a reload, the first Back goes to the previous page instead of doing nothing.
- **A comment you were writing on a card waits for you.** Close a card with Back, Escape, × or a tap outside before posting, and the comment, its @mentions and any files you attached are back when you open the card again in the same tab. Posting it clears it, even if you close the card before it finishes sending; emptying the box and removing its files forgets it, and signing out forgets it. A file picked from Files asks again before it is shared with the card.
- **The phone menu keeps Search and Home at the top.** They stay in view however far the menu scrolls, and the menu opens at the top unless the app you are in, or the board or note you have open in it, would be out of sight, in which case it scrolls just far enough to show them. A soft shade under Search and Home shows when there is more above, and the list no longer jumps back while you scroll it.
- **Questions over an open card block the card.** While "Discard changes?" or another question shows over a card, the card behind is dimmed and a tap outside the question cancels it instead of pressing a button underneath; Cancel puts the cursor back in the description.
- Widening the window after closing the phone menu with Back no longer makes the menu pop open by itself later.
- In a card comment, typing right after Ctrl+Z (or Ctrl+Shift+Z) now adds to the text it brought back, a restored @mention included, instead of replacing it.

**Search**

- **One slow search no longer slows down everyone.** Searches now run in separate helper processes with a time limit (10 seconds by default), so a search over very large or repetitive texts can no longer hold up the rest of Nook for other people. If a search runs past the limit it is stopped and you see "This search took too long and was stopped. Try more specific words." instead of an empty list; in ⌘K the other apps' results still show. Results are unchanged. Measured on one machine with 1,000 specially crafted large files: one search used to stall the whole server for 37 seconds; now that search alone is stopped at 10 seconds, while another person's search answers in about 30 ms. Ordinary searches are 0.3–1.9 ms slower, and each helper uses about 23 MB of memory.
- **What runs in the helpers:** search in notes, Files, whiteboards, collection rows, forms, goals, standups, contacts, Time and Bookings (on the search page, in ⌘K, Files, the pickers, MCP and the REST API), Knowledge's keyword ranking, Chat's search of your own chats, and the standup feed's word filter. Reports' schema search and Messages search still run as before.
- **Search stays fair when someone searches heavily.** A person who has used a lot of search time in the last minute (more than 5 seconds) can no longer take every search helper: one is always kept for everyone else, and a long search of theirs may be stopped early if someone else is waiting (with one helper, searches take turns instead and none is stopped early), with "Too many searches are running. Try again in a moment." (they can search again right away). Searching as you type in ⌘K does not count as heavy use. Someone whose searches keep running past the time limit waits longer each time (20 seconds, then a minute, then three minutes). A search that has to wait gives up after 3 seconds with "Too many searches are running", and you always get that message or "took too long" instead of a broken connection. Closing the page drops a search that is still waiting; one already running finishes on its own.
- **Two new settings.** `SEARCH_WORKERS` (default 2, from 0 to 8) sets how many helpers run; `0` runs searches inside the server as before, with no time limit. `SEARCH_DEADLINE_MS` (default 10000, from 100 to 240000) sets the time limit. Apps and scripts get two new answers: `SEARCH_TOO_SLOW` (the search was stopped) and `SEARCH_BUSY` (too many searches are running; try again shortly). See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0570).
- **Results that rank exactly the same now always come back in the same order,** in every app's search and from page to page (before, the order of exact ties was not fixed), and forms, goals and standup searches stay as fast as before.
- **Link to work** says when some apps were not searched (stopped or too busy), as ⌘K does, instead of "Nothing found you can open".
- `/api/health` no longer says whether the search helpers are running (the server log does).
- **The search helpers start with nothing from the server's settings.** They no longer read a `.env` file (or `.env.local` and the like) or a `bunfig.toml` from the folder the server runs in, so they truly start with an empty environment and hold no keys or passwords. Found before release; no released version was affected.

**Files**

- **Files tells you when its text search stopped looking, and can look further.** When the best matches for your filter are all files with the word in their name, the page now says how many matches it checked instead of showing nothing, and **Check more matches** looks through the next hundred, up to about a thousand. "No matches" no longer says that no file text matches when the search had not looked that far.

**Known issues**

- Under a deliberate attack by several accounts working together, some ordinary searches can be refused with "Too many searches are running" while the attack lasts: in a test with 6 such accounts, about 2% of ordinary searches were (with 2, under 0.5%). Nobody else's search is slowed down by it.
- The last two small changes to how search helpers are shared (taking turns with one helper, and no early stop between two people's long searches) are covered by tests and the full test suite but did not get a separate independent review.
- The "took too long" and "Too many searches are running" notices are covered by unit tests but were not checked on screen.
- On phones, Back does not close an open message edit box in Messages: it leaves the conversation, and Forward brings the edit box back with your text intact.
- On phones, the full emoji picker's search can miss keys typed right after the picker opens.
- Image previews in Messages load the original image; smaller thumbnails are not made yet.

**Upgrading**

- No migration. Back up as usual (`./scripts/backup.sh --force`), pull, rebuild with `APP_VERSION=0.57.0`, and restart. If you are on 0.55.1 or earlier, read the earlier upgrade notes too.
- Two new optional settings, `SEARCH_WORKERS` and `SEARCH_DEADLINE_MS`; the defaults suit most installs. Each install now runs 2 extra small processes (about 23 MB each) for searches by default; set `SEARCH_WORKERS=0` to run searches inside the server as before. A reverse proxy in front needs a read timeout above the search time limit plus 8 seconds (nginx's default 60 s is enough). Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0570).

## v0.56.0 — 2026-12-10

Messages polish: late agent answers count as unread, quick replies from Threads, mentions that act as one piece, file names in search, and agent answers in the Audit log.

**Agents in conversations**

- **An agent's late answer is new to you.** If you read a thread while an agent was still "Thinking…", its answer (or the sentence saying it could not answer) now counts as unread in the thread and in Threads when it arrives, in the same place in the thread.
- **Agent limits say how long.** When you have asked agents too often, the note under your message now says about how long to wait ("Try again in about 2 minutes."), worked out from the limit itself instead of always "a minute".
- **Agent answers in Messages show in the Audit log.** Each one is listed, marked **In Messages**, with who asked, which agent, when, the tokens and the outcome; the question and the answer stay in the conversation, which the log never names.
- **The @ list keeps up with agent changes.** When an agent is shared or deleted, a provider is added or removed, or the roles allowed to use agents change, open conversations fetch the @ list anew the next time you type @.
- **Turning Agents in Messages off stops answers under way** (they say "Couldn't answer: this is no longer allowed here."). This was already so in v0.55.0; the operations guide said they would finish and now says what happens.

**Threads**

- **Reply from Threads.** Each card on the Threads page has a reply box: type and press Enter to answer that thread without opening it. A reply that fails says **Not sent** with **Retry**, as in a thread; there is no box where you cannot post. What you type there is the thread's draft (the same one its thread box keeps), so Back and Forward find it, and Esc moves to the card's **View thread**.
- **The Threads count is exact.** The number next to Threads counts every followed thread with new replies, also those beyond the first page.
- **A thread link under the wrong conversation finds its way.** A link to a thread with another conversation's name in it now opens the thread in its own conversation; if you cannot read that conversation, it says the thread is not available, as for a link that never existed.

**Writing and editing**

- **A mention is one piece in Messages.** In the message box, a thread's box, the edit box and the Threads reply box, an @mention behaves as one unit: Backspace right after it (or Delete right before it) removes the whole "@Name", the cursor never stops inside a name, selecting part of a name selects all of it, text typed right next to a mention keeps it a mention (as in Slack: "@Priya Patel's"), and Ctrl+Z (⌘Z) brings a removed mention back still linked to the same person. A caret right after a mention no longer opens the @ list for that name.
- **Formatting while you edit.** Editing a message shows the same formatting row as the message box, with the same keyboard shortcuts, Ctrl+Shift+U (⌘⇧U) for a link included.
- **`@channel` asks first in big conversations.** Sending a message (or saving an edit) that notifies everyone in a large conversation asks once, naming how many people it will notify; Enter sends, Cancel takes you back to your text as you left it.
- **Removing a file before sending cleans up.** A file you upload in the message box and then remove (its ×) goes to your Bin at once, instead of waiting a day in Files › Attachments; restore it from the Bin if you change your mind.

**Search and channels**

- **Search finds file names.** Searching messages also matches the names of the files on them, so `q3-report` finds a message that only carries `q3-report.pdf`; a file you remove or put in the Bin stops matching, and only people who can read the message ever find it.
- **Searching pinned messages** (`has:pin`) finds them all at once: no more pages that come back empty with "Search older messages".
- **Long pinned messages fold.** In the Pins pane a long pin fades out over its last line with **Show more**; **Show less** folds it again. Short pins show neither.
- **Public channels say where messages go.** A public channel whose messages are also sent to another service shows the same line under its header as a private one does.

**Under the hood**

- **Messages opens with less code to load,** and searching messages builds the preview lines only for the results shown, after ranking, with the same results and previews as before. What a click or a key opens (the edit box, the full emoji picker, the sheets) is fetched in the background once Messages is on screen, so it appears at once, and what you type while it opens is never lost.
- Every row count in Messages' server code goes through the same check as the rest of the app, and a few tests that could fail on a busy machine or after other tests now pass.

**Known issues**

- The search cost noted in v0.55.1 is still open: a member who deliberately uploads about a thousand specially crafted large files can make one search hold up the server for seconds to about a minute. A fix is planned as its own wave.
- On phones, the full emoji picker's search can miss keys typed right after the picker opens.
- On phones, Back does not close an open edit box: it leaves the conversation, and Forward brings the edit box back with your text intact.
- Image previews in Messages load the original image; smaller thumbnails are not made yet.

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migrations 178, 179 and 180 run automatically on the first boot. 179 rebuilds the Messages search index once, which takes about a second per 100,000 messages at that first start; 178 and 180 are quick (a column for late answers, and three small indexes for the Audit log).
- No new settings. If you are on 0.55.0 or earlier, read the earlier upgrade notes too. Pull, rebuild with `APP_VERSION=0.56.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0560).

## v0.55.1 — 2026-12-09

Fixes on top of v0.55.0: faster search previews in every app, Files finds files that match only in their text, @Name mentions in card comments, and smaller fixes in Tasks, the phone menu and row counts.

**Search**

- **Search previews no longer make a search over large or repetitive texts take seconds or minutes.** Notes, whiteboards, collections, forms, goals, standups and contacts (the search page, ⌘K, and the `search_notes` and `search_crm` tools) built the preview line of every matching item, also of items never shown, and one long note repeating a word could take minutes. Like Files search, every app's search now builds previews only for the results on the page, after ranking, from a short part of each long text. Results and their order are unchanged; previews of short texts are unchanged, and in a long text the preview shows the first place where the searched words come together.
- **The Files page shows files that match only in their text.** When the best matches were all files whose names hold the word, the "In file text" list stayed empty; it now reads further down the results until it has them. While it searches, the list says **Searching file text…**; if the search fails it says so with **Try again** instead of "No matches", and "No matches" now means neither a name nor any file's text matched. A search that hits the rate limit waits a moment and tries once more, typing no longer reaches the limit, and **"2 in text"** in the count takes you to those files.
- **⌘K highlights the matched word** in the preview line of notes, files, whiteboards and collection rows, as the search pages do; rows keep their height. When the word is far into the text, the preview starts a few words before it, so it is always in view.

**Tasks**

- **@mentions in card comments read as "@Name"** while you write or edit a comment, instead of the raw link text; the comment is saved, shown and notified exactly as before. A mention is one piece: Backspace or Delete next to it, or typing inside the name, removes the whole "@Name", so the box never shows a name that only looks like a mention; Ctrl+Z (⌘Z) takes back a pick or a removed mention and Ctrl+Shift+Z (⌘⇧Z) does it again, each time with the mention still linked to the same person; and editing an older comment keeps every mention it had.
- **On phones,** the card dialog's header gives the card's key and column a line of their own, so a long column name or board code reads whole; the table view shows each card's key over a title of up to two lines.
- Hovering a face on a card or in the table shows the person's name, and "+N" lists the others (the first ten, then how many more); the Boards page's subtitle is no longer cut short on wide screens; an archived card's long title in My work and the list and calendar views ends in "…" again instead of pushing its **Archived** label out of the row.

**Menu**

- **The menu on phones** says **Start timer** (or shows the running card) instead of an icon alone, and its rows and buttons, Customize sidebar included, are easier to tap, in every app.

**Fixes**

- **Deleting a reminder that has already rung now works.** It was deleted, but the app answered "Reminder not found" and the deletion was missing from the audit log.
- **Sign-out counts are right.** Changing your password ("N other sessions were signed out"), an admin blocking someone or signing them out everywhere, and unlinking Google could count one session too many when that session had started a Google sign-in or link in the last hour.
- Chat and the vault's export now notice a new version of Nook from their own requests too, as the rest of the app does.

**Under the hood**

- Every write outside Messages that the server checks by how many rows it changed now counts only that write's own rows, so a check can no longer misreport when a search index or a related item changes along with it.
- Two more tests that could fail on a busy machine (a migration test's time limit, and a report review test that could meet the background check for out-of-date proposals) now pass under load.
- An agents test that failed when certain other tests had run before it now passes in any order, and a database test's plan check no longer leaves the shared connection busy for the next test file.
- The background clean-up of Messages' agent runs counts the runs it removed, no longer their steps too.

**Known issue**

- A search can still hold up the server while it ranks its matches. A member who deliberately uploads about a thousand specially crafted large files (or shares very large notes) can make one search block every request for a few seconds, and up to about a minute for searches with several phrases; the rate limit caps how often. This is unchanged or better than in v0.55.0. A fix, running searches off the main thread with a time limit, is planned as its own wave.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.54.1 or earlier, read *Upgrading to 0.55.0* first. Pull, rebuild with `APP_VERSION=0.55.1`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0551).

## v0.55.0 — 2026-12-09

Messages: ask Nook's agents in a channel, and see previews of Nook links.

People can now @mention one of Nook's chat agents in a channel and get its answer in the thread, paid from their own AI budget and with no tools, behind a new admin switch that is off by default. Links to things inside Nook get a small preview card for every reader who can open them. Both were approved after v0.54.0; previews of outside links were not, and are not built.

**Agents in conversations**

- **Asking.** With **Agents in Messages** switched on, people whose role may use Chat can @mention an agent they may use, in a public or private channel they can post in or in their notes-to-self. The `@` list has an **Agents** group (each agent's emoji tile, an **AI** badge and a description; with nothing typed, agents show right after the four most recently active people), one agent per message, and a first-use note says what asking one does. A person picked where a same-named agent was deleted is mentioned as the person.
- **What the agent sees.** That thread only: for a mention in a thread, its first message and the replies up to the mention; for a mention in the channel, that message alone, which becomes the root of the thread the agent answers in. At most 50 messages and 24,000 characters, as one entry per message so nobody can write a line that looks like someone else's, with file names but never file contents. Nothing else of the channel (other threads, members, topic).
- **What it can and cannot do.** It answers once, in that thread. It has no tools: it cannot read anyone's notes or files, call tool servers, act, notify people (mentions in its answer are plain text), post elsewhere, or start another agent. A hostile message in the thread can make the answer wrong or wasteful, or make the agent repeat its own instructions, so keep secrets out of the instructions of widely shared agents. Its knowledge bases are used only when the agent's owner allows it for Messages (below).
- **Who pays.** The person who asked: the answer is marked **AI** and "run by" them, and uses their run slots and daily AI budget.
- **What people see.** At once a "Thinking…" row with the agent, **AI** and "run by", and **Cancel** for the person who asked and the channel's managers; then the answer in place, or one plain sentence when it could not answer, telling a model error from no response and an empty answer. A refusal is told quietly under your own message and says which limit ("You've just asked agents here twice. Try again in a minute."). **Cancel** leaves no row behind (a quiet "Cancelled. … did not answer." for you) and puts the cursor back in the box. The thread's summary shows the agent's tile and says who is thinking, also after a reload and for every answer under way. Forwards, search and pins show the **AI** badge and the agent; unfinished answers cannot be pinned, forwarded or linked. For keys and outgoing webhooks an answer is marked as an agent's, with who ran it.
- **What never starts a run.** Direct messages and group messages with other people, API keys, bots, incoming webhooks, other agents, and editing a message.
- **Stopping.** Deleting your question stops the answer whenever it lands (nothing is posted, nobody is notified). An answer is not posted when the person who asked lost the agent just before it was written, and stops when they lose their place in the conversation (removed, or the channel archived or deleted) or the switch goes off. An answer under way when the server stops is marked as such at the next start.
- **Limits.** Each person may ask 2 times a minute and 8 an hour in one conversation, and a conversation gets 5 runs a minute and 20 an hour in all; a question stopped before the agent wrote anything gives its place back to the conversation, not to the person who asked. Each answer is bounded: at most 2,500 output tokens, cut and stopped at 8,000 characters, and 2 minutes.
- **The admin switch.** **Agents in Messages** in Settings → Workspace is off by default, asks before switching on, and says when no AI provider is set up. Off, the `@` list offers no agents and new mentions are refused; answers already posted stay.
- **The owner's choice about knowledge.** In the agent editor, the owner's **May use its knowledge when answering in Messages** (off by default) lets that agent search its knowledge bases there, with a warning that the answer is visible to everyone in the conversation. Knowledge searches made in Messages are audited with sizes and ids only.

**Previews of Nook links**

- Up to three links in a message to notes, files, tasks, channels, messages and other items get a small card, the first three of the first ten links that you can open, checked for each reader when the message is shown. A reader who cannot open the target sees a plain link, as for a link to nothing. Each card is one link into the app; message cards say who wrote what, and a deleted message's card goes at once.
- Nothing is stored and nothing is fetched from the internet. Links to other sites stay plain links, also when their text looks like a Nook link, and a pasted Nook address stays an in-app link.
- Cards have a fixed height, so nothing moves when they appear. When the cards' code cannot load, the links simply show.

**Fixes**

- The Threads view's copies of a bot's card and of an agent's answer now update live.
- Parts of Messages that fail to load (after a release, or offline) say "This part couldn't load." with **Retry** in their place instead of breaking the page; sheets show it in a small centred panel.
- Outgoing webhooks refuse an address that points back at this Nook on the very address they connect to (a host that changes its DNS answer between two checks is refused too).
- **Settings → Workspace:** pressing Enter or Space again right after **Switch on** no longer switches agents (or outgoing webhooks) straight back off.

**Not in this release / still not built**

- Previews of links to other sites: not approved, and nothing fetches them.
- Agents in direct messages and group messages with other people, and tools for agents answering in conversations.
- Previews in forwards, search results, and notifications.
- Deferred: answering a webhook in its HTTP reply, select menus and modals on cards, images in webhook posts, forwarding a whole thread, keywords, do-not-disturb, scheduled send, bookmarks, and custom sidebar sections.
- Still open: "You chose …" lives in the tab only (a reload or another device does not show it); the webhook rate windows are kept in memory and reset when the server restarts; answers in Messages are not listed in Chat's Audit log page (their audit rows carry ids only).

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migration 177 runs once on the first boot and is quick: it adds columns to messages for agents' answers, a small table of agent mentions, a column for each agent's knowledge choice (off), and rebuilds the small team settings table, keeping every row. Existing messages are not rewritten.
- **Agents in Messages is off** after the upgrade until an admin turns it on in **Settings → Workspace**; it needs the Chat module with a model provider. No new settings.
- When it is on, an answer sends the model provider the agent's instructions with fixed preambles and the thread as described above (authors' display names, kinds and times, file names, never file contents), marked as untrusted, and the agent's knowledge passages only when its owner allowed that. Answers are read by everyone in the conversation and sent outside Nook by the channel's outgoing webhooks, if any. No message text is logged or audited.
- Pull, rebuild with `APP_VERSION=0.55.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0550).

## v0.54.1 — 2026-12-08

Fixes on top of v0.54.0: Files search is fast again, notes keep your last words when you leave, and smaller fixes in Tasks and the editors.

**Search**

- **Files search is fast again with large text files.** Searching Files (and ⌘K's Files section, the `search_documents` tool, and "Pick from Nook" in Reports) could take over 10 seconds when many matching files repeated the search word thousands of times. Such a search now takes well under a tenth of a second. A file made to slow previews down (repeated words, unusual accents, long runs of accent marks, a word repeated in the search) no longer stalls the server either: the work for a preview line grows with the file's length only, never with how often the words appear in it, and stays within a few hundredths of a second for the largest indexed file, even for the longest search allowed. A preview no longer highlights the start of a longer word in some scripts (such as Hindi, where vowel signs end a searchable word). A word typed more than once in one search (also with other accents or capitals) now counts once, which makes such searches faster and can change the order of their results; which files are found and who can see them are unchanged. In a long file, the preview line shows the first place where the searched words come together, which can differ from before; when a quoted phrase is spread over more than about 64 characters in the file (long words, or a long run of spaces or punctuation between them), the preview shows and highlights one of its words, and the `search_documents` tool still reports that the file matched in its text.

**Notes**

- **Notes no longer lose your last words when you press Back right after typing.** A note saves its draft a moment after you stop typing; pressing the browser's Back (or closing the tab) within that moment could leave the last word or two unsaved. The waiting save is now sent as you leave, without waiting for the note list to refresh after an earlier save and, for a note of ordinary length, in a way the browser finishes even after the tab is closed, as a draft (nothing is published), and never over a newer version saved elsewhere.

**Tasks**

- **The card dialog's comment box stays on top.** In a card's comments, people's avatars no longer show through the comment box at the bottom when a comment scrolls under it.
- **Move to… on Forward.** Forward after Back now reopens a card's "Move to…" sheet at every screen width, as it already did for a note's comments; if the card was deleted or moved off the board meanwhile, Forward steps past it and Back still works.

**Writing**

- **Screen readers follow the emoji and @mention lists in notes and card descriptions.** While the `:` or @ list is open, the editor now says that a list is open and which row is highlighted, and the arrow keys move that highlight for the screen reader too, as comment boxes already did. The list closes when you move focus elsewhere, when the note becomes read-only, and when you leave the page, so it no longer reappears on its own after Back and Forward. While you keep typing after @, the people already shown stay in place until the new matches arrive, instead of flashing "Looking…".
- **One comment hint.** The comment boxes on notes, cards, goals, contacts and other items share one short hint, "Comment… @ to mention · Ctrl+Enter sends" (⌘+Enter on a Mac), which fits on one line in the note comments panel; phones and tablets show no key hint. The new card form's "Ctrl+Enter creates" follows the same rule.

**Docs**

- The architecture notes now cover the whole product (the Vault, chat and agents, reports, the Inbox, the workspace module framework, backups, search everywhere, keys and the REST API, and every migration); the operations guide's older sections say what changed in plain words; and the user guide lists the Settings sections as the app shows them, with Report data sources, Report owners and Backups for admins.

**Under the hood**

- **Steadier tests.** Two tests that could fail depending on timing (a report run's duration, and a booking test run between 23:40 and 00:10 UTC) now pass at any time and under load.
- **Button check.** The development check for buttons (labels that overflow or wrap, padding, touch target size) passes on the default screens of a fresh and a seeded instance; a few rows and compact buttons are allowed with their reasons, and no button's padding changed.

**Upgrading**

- No migration and no new settings; upgrading needs no steps beyond the usual. If you are on 0.53.0 or earlier, read *Upgrading to 0.54.0* first. Pull, rebuild with `APP_VERSION=0.54.1`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0541).

## v0.54.0 — 2026-12-07

Messages: interactive agent cards, an event stream for agents, bots in direct messages, and incoming and outgoing webhooks.

This release completes the plan for Messages ([docs/plan/MESSAGES.md](docs/plan/MESSAGES.md)). Agents can ask people to choose with buttons on their cards and hear the answer without polling, people can write to bots in direct messages, and channels connect to other tools through Slack-compatible incoming webhooks and signed outgoing webhooks, each behind its own admin switch.

**Interactive cards**

- **Buttons on agents' cards.** A message posted with an API key can end with buttons and links (`actions` blocks in `nook.blocks/v1`); buttons can ask first with a confirm. A click is recorded by the server from the stored card, never from what the browser sends, and reaches only the keys of whoever posted the card, as a `block_action` event; nobody else's keys, the web app, or webhooks see it.
- **What people see.** A click says "Sent to Deploy Bot…" until the bot updates the card, or "No answer yet. Try again?" after 10 seconds. Buttons are off, with the reason on hover, where you cannot post (archived conversations, a public channel you are only previewing, Threads and Mentions for a channel you left); forwarded copies and search results keep a card's links but never its buttons.
- **"You chose …".** The person who clicked sees "You chose Reject · 1:45" under the card for as long as the page is open; everyone else sees only the bot's own update, so bots should name who acted ("Rejected by Asha").

**For agents**

- **`update_message`.** An agent answers a click by replacing its card: the tool replaces the text and card of a message its key's owner posted through a key, shows no "(edited)" mark, notifies nobody, and cannot touch other messages or delete anything.
- **The event feed without polling.** `list_message_events` can wait up to 25 seconds for the next event, and `GET /api/v1/messages/events` streams the same feed to a key (`text/event-stream`, resumed by cursor). Both re-check the key while open and have their own slots (2 per key, 100 per instance), so they never hold up other tool calls. The stream answers GET only and gives its slot back when the client leaves; narrowing a key's grant stops the very next events from outside it.
- **Bots in direct messages.** Admins and members can open a direct message with an integration from **New message → Bots** (listed first); the integration's own key reads and answers it.
- Messages tools refuse unknown arguments by name.

**Incoming webhooks**

- **Post from other tools.** A channel manager or owner creates a secret URL in the channel's details → **Integrations** that tools built for Slack can post to: text, Block Kit, and attachments are translated, and what cannot be shown is counted in a quiet line under the message. The URL is shown once.
- **Write-only and quiet.** It can only post, under the webhook's name with a **BOT** badge, who added it, and its emoji, and it notifies nobody unless **May use @channel** is on (turning that on asks you to confirm it's you). No Slack payload can assemble a Nook mention, and webhook names cannot imitate people with look-alike letters or take reserved names.
- On by default.

**Outgoing webhooks**

- **Send a channel's messages out.** A channel manager or owner can have new, edited, or deleted messages (all, or only those with chosen words) sent to an https address, signed with Standard Webhooks headers and a `whsec_…` secret shown once. Sends go through the same outbound guard as agent chat, and Nook never sends a webhook to itself, whatever the allowlist says.
- **Visible to everyone.** Every member sees where the channel's messages go in **Integrations**, and a private channel whose messages are sent out says so under its header.
- **Delivery.** Failed deliveries are retried after 30 s, 2 min, 10 min, 1 h, and 6 h. A delivery waiting for its retry steps aside, so order is best-effort (receivers should order by timestamp); after 3 failures in a row new deliveries wait for the next retry instead of hammering a receiver that is down, and **Retry now** sends what waits at once. Deliveries waiting for a paused webhook no longer hold up anyone else's, and sends run in a fair pool, so a few slow receivers cannot starve the rest.
- **The delivery log** keeps 7 days without content and says what is happening in plain words ("Waiting to retry (attempt 2, next in 9 min)", "Waiting for an earlier delivery", "Gave up after 6 attempts (last answer 500)", "Not sent: the message was deleted"), with the date and time each was made and sent. **Send again** shows only where it would work and says why otherwise: it is refused for a deleted or edited message, or once the webhook's URL changed. Deleting a message drops its waiting deliveries and wipes their stored content, and an edit sends the current text.
- Off by default.

**Managing webhooks**

- Channel details → **Integrations** lets managers add, pause, rename, re-key, and remove webhooks; creating, re-keying, and removing ask you to confirm it's you. Closing the shown-once URL or secret without copying asks first; the `curl` example wraps and has its own Copy, and Copy works on plain-http addresses by selecting the text.
- An address Nook refuses says why without configuration names; admins also get **How to allow it**. The outgoing form states everything that is sent.
- A paused webhook's bell notification opens its channel's Integrations with the webhook highlighted. The channel's name opens its details, which are wider on computers.

**Admin switches**

- **Settings → Workspace** has **Incoming webhooks** (on by default) and **Outgoing webhooks** (off by default), and an overview of the webhooks in use, which reads as cards on phones. Off means nothing new can be created, incoming URLs answer "not found", and nothing is sent; existing webhooks resume when the switch is turned back on. Turning a switch off or on updates open conversations at once.
- New optional setting `MESSAGES_WEBHOOK_ALLOWED_HOSTS`: hosts inside your network that outgoing webhooks may reach.

**Fixes**

- Re-authentication attempts at the webhook routes are limited and audited, and webhook names are vetted like usernames.
- A titled Slack attachment no longer shows a colour pill.
- A conversation's details and the New message picker load when first opened, so the Messages code is smaller than in v0.53.0.

**Docs**

- The README, the user guide, the architecture notes, the operations guide, and the docs site now describe Messages as a whole (channels, direct messages, mentions, search, files, agents, and webhooks), threaded comments on notes, and emoji, with the Messages URLs, its Settings → Modules row, its email, and its key permissions.

**Not in this release / still open**

- Nook chat agents as @mentionable participants in channels, and link previews, are not built; they wait on an operator decision.
- Deferred: answering a webhook in its HTTP reply, select menus and modals on cards, images in webhook posts, starting a webhook by @mentioning its name, forwarding a whole thread, keywords, do-not-disturb, scheduled send, bookmarks, and custom sidebar sections. Webhooks are for channels only, never direct messages.
- Still open: "You chose …" lives in the tab only (a reload or another device does not show it); the Threads view's copy of a card does not get the bot's update until it reloads; a public channel shows where its messages go only in its details, not under its header; the webhook rate windows are kept in memory and reset when the server restarts.

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migration 176 runs once on the first boot and is quick: it rebuilds the small event log to accept card button clicks, keeping every row and the event id counter (agents' cursors stay valid), adds columns to messages for webhook authors, dropped parts, and card updates, and adds the webhook and delivery tables. It can only be undone by restoring that backup.
- **Incoming webhooks are on and outgoing webhooks off** after the upgrade; both switches are in **Settings → Workspace**. New optional setting: `MESSAGES_WEBHOOK_ALLOWED_HOSTS`. Keep `DATA_DIR/workspace.key` in your backups: it seals outgoing webhooks' signing secrets.
- The key stream is Server-Sent Events like Nook's other streams; a reverse proxy needs no change unless it buffers such responses.
- Pull, rebuild with `APP_VERSION=0.54.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0540).

## v0.53.0 — 2026-12-06

Messages: files and images, pins, forwarding, per-conversation notifications, and search operators.

This release adds what people do every day around a conversation: share files and images, pin and forward messages, choose how each conversation notifies you, archive, delete or convert channels, search precisely, and format without remembering Markdown. The rest of the plan ([docs/plan/MESSAGES.md](docs/plan/MESSAGES.md)) comes in later releases.

**Files and images**

- **Attach files.** The paperclip in the message box and the thread box offers **Upload from computer** and **From Files**; you can also paste an image or a file, or drop files onto the conversation. Up to 10 files go with one message, and a message can be files only. Each file shows as a chip with its progress. Three upload at a time and the rest wait, a busy server is retried by itself, and a file over the size limit is refused before it is sent. **Send** waits for the uploads and says why. Drafts keep only the text.
- **Where uploads go.** Uploads land in your **Files › Attachments** folder and count toward your storage. A file picked **From Files** from outside that folder asks first, since people in the conversation will be able to open it.
- **How they look.** Images preview in boxes sized before they load, so nothing moves (several as a grid), and small images are not blown up. A click opens the app's viewer with **Download** and who sent it; with several images, ← / → step through them. Other files show as a row with their type, name, size, and **Download**. Image sizes are read from the file itself.
- **Who can open them.** Whoever can read the message, and only while they can: leaving the conversation, the message being deleted, the conversation going to the Bin, or the uploader deleting the file (the message then says **File removed**) ends it. Nobody else finds the file in Files, search, or through API keys outside their reach.
- **Who can attach.** Admins and members. Viewers and guests open and download files in their conversations but cannot attach them; a pasted or dropped file says why. Files dropped where they cannot go (an archived channel, one you are only reading) are caught and explained.
- **Taking a file off.** Edit your message and press × on the file; it stays in your Files. Removing your file from a message through Files updates the conversation, and a message left empty is deleted.

**Pins**

- **Pin to conversation** in a message's menu (or the phone sheet) pins it for everyone, up to 100 per conversation; anyone who can post may pin and unpin. The message says who pinned it, and a line in the conversation says so too.
- The pin button at the top right, with the count, opens **Pinned** beside the conversation (its own page on a phone), newest first, each with **Jump to message** and **Unpin**. Nothing can be pinned in an archived channel.

**Forward**

- **Forward message…** sends a message to up to five conversations you can post in, with an optional comment of your own. Each gets a card naming the original author, the time, and where it came from: a public channel by name, otherwise only "a private conversation" or "a direct message". **View original** shows only to people who can read the original.
- A forward mentions nobody new: only the people the original mentioned show as chips. Files go along only if you uploaded them; others show "File not shared". Forwarding items from your own Files asks first in the Forward dialog, naming them (**Share and forward** or **Cancel**), as posting them does.
- If any conversation refuses (you are not a member, it is archived), nothing is sent and the dialog marks which one. A message too long to forward says so in the dialog instead of failing.

**Archive, delete, and convert**

- **Archive channel** (managers and owners, in a channel's details): the channel becomes read-only but stays readable, searchable, and linkable. It leaves everyone's list, a bar with **Unarchive** takes the message box's place, and archived channels are listed under **Browse channels › Archived**.
- **Delete channel…** (owners): the channel goes to the Bin for 30 days with everything in it, unreadable for everyone meanwhile, and an owner restores it from **Settings › Bin**. Restoring a channel whose name another channel took meanwhile says so. A large channel is purged in small steps without holding up other work.
- **Make private…** and **Make public…** (owners; making a channel public means typing its name, since everyone on the team will be able to read its full history, files included). A line in the channel records the change.
- **Convert to private channel…** in a group conversation's people sheet turns it into a private channel with the same people and history, you as owner. It cannot be undone. Direct messages are never archived, deleted, or converted.
- A public channel you are reading that becomes private, is deleted, or is archived updates at once; a deleted channel that is restored opens again by itself.

**Notification level, mute, and starred**

- **Your level per conversation.** The bell at the top of a conversation (or the ⋯ on its row in the list, or a long press on a phone) sets **All new messages**, **Mentions** (the default for channels), or **Nothing**. Direct messages default to All.
- **Mute conversation** greys its row, drops the bold, and stops its notifications; only a direct @mention of you still shows as a number. Under **Nothing** or mute, `@channel` neither notifies you nor adds to the number.
- **Star conversation** puts it in a **Starred** section at the top of the list, channels and direct messages together.

**Search operators**

- `in:`, `from:`, `has:file|link|pin|reaction`, `before:`, `after:`, `on:`, and `is:thread` work on the search page, in ⌘K, and for agents, on their own or with words; several narrow together. An operator naming a conversation or person you cannot see matches nothing.
- As you type, the search box suggests operators and their values, and **?** lists them. Enter searches exactly what you typed (`from:me` stays yours), a partly typed `in:` is not turned into a filter, and a value an operator cannot use gets a clear line. The **Conversation** and **From** pickers write `in:` and `from:` into the box.
- A hit that is only files shows its files.

**Formatting toolbar**

- **Aa** in the message box and the thread box shows a row for bold, italic, strikethrough, code, link, lists, quote, and code block, with Slack's shortcuts (Ctrl+Shift+U adds a link). The message is still stored as Markdown.
- Ctrl+Z undoes a format, an emoji pick, or a mention pick like typing. Bold or italic around a mention keeps it a mention.

**For agents**

- **Files.** `post_message` and `reply_in_thread` take `fileIds` (up to 10) when the key also has **Files: write**: files the key's owner uploaded as attachments. Messages from the read tools now carry `files`, `pinned`, and `forward`.
- **Pins.** `list_pins`, `pin_message`, and `unpin_message`.
- **Search.** `search_messages` accepts the search operators.
- No tool archives, deletes, converts, forwards, or changes your settings.
- **New endpoints** for the web app, under `/api/messages`: `PUT` and `DELETE /messages/:id/pin` and `GET /channels/:ref/pins` for pins, `POST /messages/:id/forward`, `POST /channels/:ref/archive` and `/unarchive`, `DELETE /channels/:ref` to move a channel to the Bin, `POST /channels/:ref/convert`, `PATCH /channels/:ref/membership` for your level, mute, and star, and `GET /search/suggest` for operator suggestions. Posting takes `fileIds` (uploaded with `POST /api/files?attachTo=message`), editing takes `removeFileIds`, and `GET /channels?archived=1` lists archived channels. The Bin has a new `channel` type.

**Fixes and speed**

- The stall on the first click after a popup inside Messages (such as the reaction picker) opened and closed is gone.
- Switching between open conversations is quicker: the list no longer redraws every row.
- A file posted in more than 20 messages now opens for everyone in each of those conversations; it could answer "not found".
- `@channel` shows, before you send, why it will not notify anyone or how many people it will tell.
- Taking ownership of a channel without an owner leaves a line for everyone.
- One time format across Messages, and larger touch targets for small links on a phone.
- An image in a thread at laptop width stays inside the thread, a large image fits the viewer without scrolling, and a file that did not upload shows "Not uploaded" in full on a phone.
- A group conversation's pin and bell sit at the right of its header, and a list row's menu is no longer cut off at the list's edge at laptop width.
- On a phone, lifting the finger after a long press on a list row no longer picks the choice that opened under it (it could mute the conversation).
- Carried over from the last release: private channels show a lock in ⌘K; the full emoji picker says "Loading emoji…" while it loads; only one message toolbar shows at a time; a just-opened empty direct message keeps its place after a reload; the browser's Forward reopens the phone's emoji sheet after Back closed it; message search results and ⌘K rows show plain text instead of Markdown marks (messages indexed before this release keep their old text until edited).

**Not in this release (planned for later releases)**

- Interactive agent cards, and incoming and outgoing webhooks, come next.
- Forwarding a whole thread, keywords, do-not-disturb, scheduled send, bookmarks, and custom sidebar sections are deferred.

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migration 175 runs once on the first boot. It only adds tables, columns, and indexes (files on messages, pins, forwards, starred conversations), and marks existing messages that hold a web link for `has:link`. It can only be undone by restoring that backup.
- No new settings. Pull, rebuild with `APP_VERSION=0.53.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0530).

## v0.52.0 — 2026-12-06

Messages: direct messages, @mentions, notifications, and search.

This release makes Messages a place where people reach you: direct messages, mentions that notify, threads you follow, and search across everything you can read. It also makes switching channels instant and stops the thread from covering the channel. The rest of the plan ([docs/plan/MESSAGES.md](docs/plan/MESSAGES.md)) comes in later releases.

**Direct messages**

- **One-to-one and group conversations.** **+** next to **Direct messages** (or **New message** while you have none) opens a people picker: add one person, or up to eight as chips, or pick **Note to self** for a space only you see. The same people always open the same conversation, and a conversation can have at most nine people.
- **Private to the people in it.** Only its people see a direct message. Nobody else, admins included, can see it, find it, search it, or even tell that it exists.
- **Fixed people.** Nobody joins, is added or removed, leaves, or renames a direct message. Instead of a topic it shows its people, with a people sheet (no roles) and an intro at the start.
- **The list.** Direct messages are newest first, each with a yellow count of unread messages; one you just opened goes to the top. **Close conversation** (the **×** on its row) takes it off your list until the next message brings it back.
- **Who you can pick.** Viewers can start a conversation with anyone on the team; guests only with people they already share a conversation with. Blocked people and integrations cannot be picked. Starting a conversation tells the other person nothing until the first message, and you can start at most 20 new ones a minute.

**Mentions and notifications**

- **@mentions.** Type `@` in the message box, the thread box, or while editing. The list shows the people in the conversation first (those who wrote last first, you last), then people who could read a public channel, marked "Not in this channel", and **@channel** where you may use it. It closes when what you type matches nobody, and Enter then sends.
- **How mentions look.** While you write, a mention shows as `@Name` or `@channel` (never a code) and becomes a mention when you send or save; typing `@channel` yourself also works where you may use it. In the timeline mentions are chips with the person's current name (yours highlighted), and a message that mentions you is tinted. Only mentions Nook recorded become chips: a link written by hand to a person stays plain text.
- **Who is notified.** Only people in the conversation. If you mention someone who is not, a note under your message says so, with **Add to channel** where you may add people (or **Dismiss**). **@channel** is open to anyone in conversations of up to 30 people and to managers and owners in bigger ones. Keys and integrations cannot use it.
- **Notifications.** You hear about mentions of you, **@channel** in conversations you are in, every message in your direct messages, and replies in threads you follow, never your own messages. They come through the bell, push (if you turned it on), and a new **Messages** email category in Settings → Notifications, on by default. A notification names the person and the conversation, never the message's words. There is one bell row per conversation or thread, and reading the conversation clears it. Email waits ten minutes and is skipped if you read the messages meanwhile.
- **Opening a notification** from the bell, ⌘K, or a link elsewhere goes straight to the message, highlighted, and marks it read, also while Messages is already on screen.

**Threads and Mentions views**

- **Threads** and **Mentions** sit above the channels, each with a count. **Threads** lists the threads you follow, newest activity first, each with its first message, the latest replies, "N new", and a reply box. You follow a thread you started, replied to, or were mentioned in; **Follow** / **Following** in an open thread, or the message's menu, changes that. A thread with new replies says "N new" under its message, and an open thread is marked read after a second on screen.
- **Mentions** lists the messages that mention you, newest first, each opening the message.
- A mention or **@channel** in a thread reply stops counting once you read the thread, even if you do not follow it, and its email is then skipped.

**Search**

- **Search messages** at the top of the list, `/` when you are not typing, or Ctrl+Shift+F (⌘+Shift+F on a Mac) opens the search page; Ctrl+F stays your browser's own find. Results are newest first with the matching words marked, and you can narrow them by conversation and by person. Each result opens the message, highlighted.
- ⌘K adds a **Messages** group under **Channels**, ending with **See all message results**. A direct-message hit reads like "Priya Patel · Direct message".
- Search only ever covers what you can read: your conversations, and public channels if you may browse them. It ignores one-letter words, matches two-letter words exactly, and uses at most eight words of a query. Searching more than 20 times in 10 seconds asks you to wait a moment.

**Reactions and emoji**

- **Any emoji as a reaction** on a message: **More emoji…** opens the full picker (on a phone, as a sheet). A message can have at most 20 different emoji, and a note under it says so when the limit is reached; reactions from blocked accounts do not count toward it. Reactions elsewhere in Nook keep the twelve quick ones.
- **Slack-style emoji names** such as `:thumbsup:` and `:thinking_face:` now work everywhere you can type `:`, and the emoji list and picker show names that start with what you typed first.

**Layout and speed**

- **Instant switching.** The last three channels you opened stay ready, so switching back to one is instant and exactly where you were.
- **The thread never covers the channel.** When there is room, the channel list, the channel, and the thread sit side by side. In a narrower window the channel list steps aside while a thread is open (**Channels** brings it back); narrower still, the thread takes the channel's place with a back arrow, as on a phone. Wide cards and tables are no longer cut off.
- **Unread everywhere.** The sidebar's Messages row shows a dot for unread channels and a yellow count for mentions and direct messages, also in the narrow sidebar and the phone menu. Inside Messages it is live; elsewhere it checks every 15 seconds while the tab is in front (every 60 seconds after a refusal), and open tabs share each check. That check is cheap and lightly rate-limited. Channel rows show a yellow count for mentions. Any module can now give its sidebar row such a badge.
- Loading a channel no longer shifts its layout, and scrolling a long channel no longer stalls when "Jump to recent" comes or goes. Posting, editing, and deleting stay fast as the search index grows, and emptying a large channel from the Bin takes milliseconds instead of seconds.

**For agents**

- **`search_messages`** (MCP, and REST at `POST /api/v1/tools/search_messages`, with **Read messages**): a `query`, an optional `channelId`, and a `limit` of up to 50 return hits with a snippet, only in the conversations the key reaches. It shares the 20-searches-in-10-seconds limit with ⌘K.
- **Direct messages and keys.** A key reaches a direct message only when its grant names it (the picker lists yours as "DM: Asha, Bo"); a grant for every channel does not include them.
- **New endpoints** for the web app, under `/api/messages`: `POST /dms` and `GET /dm-candidates` to open direct messages, `POST /channels/:ref/hide` to close one, `GET /channels/:ref/mentionable` for the `@` list, `GET /threads` and `GET /mentions` for the two views, `PUT` and `DELETE /messages/:id/follow` and `POST /messages/:id/thread/read` for thread follows, `GET /search`, and `GET /unread`, which returns counts only, for the sidebar.

**Fixes worth knowing**

- A channel left without an owner offers its longest-standing manager (else member) **Become owner** in its details.
- ⌘K heads channel results **Channels**.
- Search keeps looking while a page comes back empty and only says "No messages match" when there is nothing more; a stray control character no longer fails a search.
- On phones no stray reaction buttons show through the thread, the emoji sheet's tabs fade at the edge, and the people picker's long names, Escape, and field sizes are fixed. A reaction picked on a phone goes through the same 20-emoji check, and one picked while the emoji set is still loading is added once it has loaded. Reaction chips keep their size while the emoji set loads.
- The Mentions view has one link per card (links inside a message open themselves), and a closed or removed conversation leaves no thread or notice counts behind.
- A mention of someone outside the conversation no longer reveals their name.
- Signing out and in as someone else without reloading no longer reuses the previous person's `@` list or badge counts.

**Not in this release (planned for later releases)**

- Files and images in messages, pins, archiving or deleting a channel, forwarding, per-conversation notification levels and mute, and a formatting toolbar.
- Webhooks (incoming webhook URLs and signed outgoing webhooks) wait on an operator decision.

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migrations 173 and 174 run once on the first boot. 173 adds direct messages, mentions, thread follows, and the message search index, which it fills from your existing messages; 174 lets reactions use any emoji name, keeping every reaction. They can only be undone by restoring that backup.
- A development or test database that ran an early, unreleased draft of migration 173 already lists 173 as applied: delete its row from `schema_migrations` (`DELETE FROM schema_migrations WHERE id = 173;`) or rebuild the database, then restart. Released databases are not affected.
- The new **Messages** email category is on for everyone after the upgrade; each person can turn it off in Settings → Notifications or from the link in any such email.
- No new settings. Pull, rebuild with `APP_VERSION=0.52.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0520).

## v0.51.0 — 2026-12-05

Messages: team chat in channels, with agents that post structured cards.

This is the **first wave** of Messages. It covers channels, threads, reactions, unread, and agents; the rest of the plan ([docs/plan/MESSAGES.md](docs/plan/MESSAGES.md)) comes in later waves.

**Messages**

- **Channels.** Open Messages from the sidebar (the `#` row). Create public or private channels, browse and join public ones, set a name and topic, add and remove people, and give them roles. Your channels sit in their own column with unread ones in bold; they are also a group in ⌘K.
- **Private means private.** Only members see a channel's messages. Admins do not see private channels they are not in, and guests and integrations see only the channels they were added to.
- **Writing.** Messages are Markdown. They appear the moment you send them; if the server does not take one, it shows "Not sent" with Retry, and one that failed because Nook could not be reached is sent again when it is back. Edit your own messages (↑ in an empty box edits your last one) or delete them (the text is wiped). Drafts are kept per channel and per thread on this device, for you only.
- **Threads.** Reply to any message in a side pane (full screen on a phone), and tick "Also send to #channel" to post the reply in the channel too.
- **Unread.** A red "New" line marks your first unread message, "Jump to recent" takes you back to the bottom, and Mark unread sets your place again.
- **Reactions and emoji.** The same twelve reactions as task comments. The message, thread, and edit boxes have the `:` list and `:name:` conversion, and the smiley opens the emoji picker.
- **Live.** New messages, edits, reactions, and member changes arrive without a reload and catch up after a dropped connection. Being removed from a channel clears it from the page at once.
- **On a phone** one pane shows at a time, and Back and Forward step through the channel list, a channel, a thread, and sheets.

**Messages for agents**

- **Key permissions.** Nook keys get **Read messages** (`messages:read`) and **Post messages** (`messages:write`), optionally limited to chosen channels you are in. A key only ever reaches channels its owner is a member of. Integrations can be added to channels as members and post as themselves with a BOT badge; a person's key shows "via <key name>".
- **Tools** (MCP, and REST at `POST /api/v1/tools/<name>`): `list_channels`, `get_channel`, `read_messages`, `read_thread`, `get_message`, `post_message`, `reply_in_thread`, and `list_message_events`. Nothing deletes messages, changes members, or creates channels. A `clientId` makes a retry safe.
- **Structured cards.** A post carries Markdown text plus optional `nook.blocks/v1` blocks (headers, sections with fields, tables, code, lists, status labels), shown as a card in the channel.
- **Event feed.** `list_message_events` returns what happened in your channels after a cursor (new, edited and deleted messages, thread replies, reactions, channel and member changes), kept for 7 days.

**Not in this release (planned for later waves)**

- Direct messages and group DMs; @mentions and notifications (bell, push, mail); a Threads and Mentions view; message search; any emoji as a reaction.
- Files and images in messages, pins, archiving or deleting a channel, forwarding, per-channel notification levels and mute, a formatting toolbar.
- Buttons on agent cards and faster ways for agents to wait for events. Incoming webhook URLs, signed outgoing webhooks, Nook chat agents in channels, and link previews wait on an operator decision.

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migration 172 (`messages`) runs once on the first boot and is quick: it adds the channel, member, message, and event-log tables. It can only be undone by restoring that backup.
- Messages is on after the upgrade and appears in the sidebar. Each person can switch it off for themselves in Settings → Modules.
- Existing keys do not gain the new permissions; give a key **Read messages** or **Post messages** to use the tools.
- No new settings. Pull, rebuild with `APP_VERSION=0.51.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0510).

## v0.50.0 — 2026-12-05

Threaded comments on notes, and emoji as you write.

**Emoji**

- **Emoji while you write.** Type `:` and two letters (`:ta`) in a note, a card description, or a comment box and a short list of matching emoji appears by the cursor; ↑ ↓ and Enter or Tab add one, Esc closes it. GitHub's names work (`:tada:`, `:+1:`, `:rocket:`), plus emojibase's names for emoji GitHub has none for, and typing the closing colon of a whole name (`:tada:`) turns it into the emoji. Nothing opens inside code or in text like `10:30` or `https://…`, and pasted text is never changed. On Android keyboards that suggest words as you type, the list and the conversion may not appear; the keyboard's own emoji and the picker always work. See [Emoji](docs/USING.md#emoji).
- **An emoji picker in notes and comments.** `/emoji` and the new **Insert emoji** button in the note toolbar (⋯ on a phone) open the picker at the cursor; comment boxes on cards and workspace items have a smiley button next to the paperclip. The picker now has about 1,870 emoji (up to Emoji 15.0) including a **Flags** category, search by name, keyword, or `:name:`, and a **skin tone** choice. Near the bottom of the window it opens above the button or cursor. Skin tone and Recently used are kept in this browser.
- The agent editor's emoji picker uses the same, larger set (only emoji that fit an agent icon).
- If the emoji list or picker cannot load (a tab left open across an update, or offline), Nook shows a short notice instead of reloading the page; the next try loads it.
- Emoji stay plain text: no migration, no new settings, no server change.

**Comments on notes**

- **Comment on a note in threads.** **Comments** in the note's toolbar opens a panel beside the note (full screen on a phone) with **Open** and **Resolved** threads and a count of open ones. Comment on the whole note, or select text and press **Comment** (or `Ctrl+Alt+M`, `⌘⌥M` on a Mac) to start a thread on that text, which is highlighted in the note. Clicking a highlight opens its thread.
- Reply, @mention people, react, attach files, and add emoji (the `:` list and the smiley button), as on other comments. **Resolve** and **Reopen** come with **Undo**, and a reply reopens a resolved thread. **Copy link** gives a link that opens the note on that thread. Deleting a comment can be undone.
- **Can comment** is a new sharing level for notes and folders, for people, groups, and **Everyone signed in**: those readers can comment but not edit. The thread's author, editors, and the owner can resolve threads. Viewer and guest roles still only read.
- If the quoted text is removed or rewritten, the thread stays and says "Original text removed"; if the text comes back, so does the highlight. To people who read the published note (and to MCP keys), a thread whose text is not in the published note (only in the draft, or removed since) says "On text that isn't in the published note", without the text, until that text is published. Comments are not part of versions, so publishing or restoring a version leaves them alone.
- The note's owner hears about new threads, and everyone in a thread hears about replies, in the bell and in the **Comments on your cards and items** email. Notifications and email never contain the comment. Comments are hidden while a note is in the Bin and come back when it is restored.
- **MCP and REST:** `list_note_comment_threads` and `get_note_comment_thread` (Read notes), `comment_on_note` and `resolve_note_comment_thread` (Write drafts). They work only on notes the key reaches and where you may comment. No key can edit or delete a comment.
- Migration 165 adds the comment thread and read-marker tables, the Can comment level, and the "everyone signed in" level for notes and folders. No new settings.

**Upgrading**

- Back up first (`./scripts/backup.sh --force`). Migration 165 (`note_comments`) runs once on the first boot and is quick; it can only be undone by restoring that backup.
- **Can comment** is a new level: every existing note and folder share stays at the level it had (view stays view), and "everyone signed in" starts at view. People who can only view a note can't comment on it until its owner raises them to Can comment.
- No new settings. The new devDependency `emojibase-data` (pinned) is used only to build the emoji catalog that ships with the app; nothing new runs on the server.
- Pull, rebuild with `APP_VERSION=0.50.0`, and restart. Details are in [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrading-to-0500).

## v0.49.0 — 2026-11-18

- **"A new version of Nook is available."** When a new build goes live while you have Nook open, a notice with **Reload** and **Later** appears at the bottom of the window, above the toasts and, on a phone, above the bottom bar. Nothing reloads by itself. Reload saves an open note first and asks before cancelling uploads or leaving unsaved settings, as switching apps does. Later hides the notice for that version for the rest of the session. ⌘K offers **Reload to update** while an update is waiting.
- The tab checks for a new build when it regains focus, comes back online, every 10 minutes while it is visible, and when a page part fails to load. Every API response now carries `X-Nook-Build`, and `GET /api/build` returns the build the server is serving. Development builds never show the notice.
- When a page part from an old release is missing, the one automatic reload now saves the open note and asks the same questions first. If you decline, it shows the notice instead of reloading.
- No migration and no new settings.

## v0.48.1 — 2026-11-17

- **Removing an outside calendar feed in Bookings** no longer says "Calendar not found": the feed was removed, but its busy times were counted as extra deleted rows.
- **Cancelling standup and other schedules** reports the right number cancelled.
- **Tasks cards with Time on** no longer draw an empty footer line when no time is logged (D888).
- The full test suite and the Docker verify build pass again; seven tests that leaked shared state between files are fixed.
- No migration and no new settings.

## v0.48.0 — 2026-11-17

**Link history names what was linked**

- A card's Activity and an item's Activity tab now name the goal, note, card, or other item that was linked or unlinked ("linked the goal Q3 plan"), with its current name, when you can open it. If you can't, it still says only what kind of item it was.

**Search everything from ⌘K**

- The command palette (`⌘K`, `Ctrl+K`) now searches your work in every app as you type: notes, cards, calendar events, files, whiteboards, collections, reports, your own chats, contacts, goals, forms, bookings, standups, time, and townhall. Results are grouped under each app, and the arrow keys move through all of them. **Search notes for "…"** is still the last line.
- You only see what you can open. Chats shared with you are not searched, only your own.
- With nothing typed, **Recent** now lists what you opened lately of any kind (a goal, a contact, an event, a report…), not only boards, collections, and notes. It is checked each time, so renamed items show their new name and removed ones drop out.
- **Link work** now finds notes, cards, files, whiteboards, collections, rows, reports, and events by name, besides goals and contacts.
- Fixed: a link to a shared note could show, in its address, the title of a draft its owner had not published yet. Links now use the published title.
- API: `GET /api/search` has three new scopes, `cards`, `events`, and `chats`, and every built-in result now also carries `ref: { kind, id, title, href }`. See docs/plan/API_CONTRACTS.md.

**Fixes and gaps: the Bin, AI usage, week start, exports**

- The Bin names the apps' items (Form, Goal, Standup, Contact, Company, Deal, Contact book, Time project, Booking type, Townhall session) with their own icons, instead of "Item". An **Apps** row of filters lists the apps that have something in the Bin. Restoring one offers **Open**.
- Restoring a goal from the Bin works again (it always said the goal was no longer in the Bin).
- **Settings → AI → Usage** (admins): runs and tokens per day, by person or by agent, for the last 7 to 90 days, with a chart and a table of totals. Counts only: no chat is read there.
- **Public townhall links** is a workspace setting of its own (Settings → Workspace). Before, "Public forms and polls" also closed townhall audience links. Upgrading keeps each workspace as it was.
- **Week starts on** now applies to Calendar's month view, the month grid of a board's calendar, the booking pickers in the app, and the board timeline's weeks. Your units (week start and how durations show) are also read when the app opens; before, they took effect only after you changed them in Settings → Workspace.
- Admins can **reset a member's booking link name** from the member's page in Settings → Team (it was only in the API).
- MCP: `restore_form`, `restore_goal`, `restore_contact`, `restore_company`, `restore_deal`, and `bin_` / `restore_` tools for time projects and townhall sessions (each with `bin:write`).
- A card shows the goal it contributes to, with the goal's progress, on its face. Each key result shows a small line of its progress over time.
- **Export to CSV** for Goals (the list as filtered), Standups (every round's answers you can read), Bookings (Upcoming, Past, or Cancelled), and a board's cards (the download button beside Board settings).
- Removed two endpoints nothing used: `PUT /api/crm/pipelines/:id/stages` (use `PATCH /api/crm/pipelines/:id`) and `GET /api/crm/search`.
**Comments on workspace items: notifications, reactions, files, and Undo**

- A comment on a goal, deal, contact, booking, form response, standup answer, townhall question, or one of the new Activity panels now notifies the people the item belongs to (its owner, assignees, and contributors, and the owner of the form, standup, or project it is in), and a reply notifies the person you replied to. You never hear about your own comments, and someone you @mention gets one notification, the mention.
- These come by email too, under **Comments on your cards and items** (Settings → Notifications → Email), grouped every 10 minutes. The email never contains the comment's text, and is skipped if you can no longer open the item or the comment was deleted.
- React to item comments with the same emoji as task comments, and attach files to a comment (the paperclip). Files open for the people who can open the item, and only while they can.
- Deleting a comment shows **Undo**, which brings it back with its reactions and files.
- A notification or email about a comment on a form, standup, townhall, booking type, or time project opens its Activity panel, and links like `/time/projects/…?tab=activity` and `/bookings/types/…?section=activity` open the right tab or section.
- Comments no longer leave an empty gap under their text when nobody has reacted yet.

**Sharing workspace items tells people**

- When you share a form, time project, goal, standup, contact book, booking type, or townhall with someone by name, they get a notification and a "Shared with you" email, and it shows in their daily digest.
- The daily digest description in Settings now lists the workspace sections it can include.

**Activity on forms, standups, townhalls, booking types and time projects**

- A form, a standup, a townhall session and a time project have a new **Activity** tab, and a booking type an **Activity** section at the end of its editor. It lists what changed, who did it and when (published, closed, renamed, rounds opened and closed, weeks submitted and approved, and more), and you can comment there.
- Anyone who can open the item sees its activity. Respondents who only answer a form, and people who join a townhall from its audience link, don't.

**Email from Time, Goals, and Contacts**

- The Time, Goals, and Contacts switches in Settings → Notifications → Email now send email: a week submitted for your approval, your week approved or returned, a project's budget alerts; a goal at risk or off track, a check-in due, being made a goal's owner or contributor; a follow-up due, a deal you now own, and a deal you own won or lost.
- The email is checked again when it is sent: if you can no longer open the item, or the moment has passed (the goal recovered, the follow-up is done), nothing is sent. Notes and reasons are never emailed.
- You hear when someone makes you a goal's owner or adds you as a contributor.

**@mentions**

- Type @ in a card's comments or description, or in a comment on a goal, deal, contact, standup answer, booking or form response, to mention someone. Pick them from the list with the arrow keys and Enter, or with the mouse; they show as a chip that opens their profile.
- The people you mention who can open the card or item are notified in the bell and on their phone. Editing the text notifies only people you newly add, and you are never notified about yourself.
- People who can't open the card are shown greyed out ("Can't see this card"). A mention never shares the card: share the board first.
- A card's history shows who was mentioned. Notifications has a new **Mentions** view.
- MCP: `find_people_to_mention` finds people and gives the mention text; `comment_on_card` and `create_card` notify mentioned board readers.
- You can also mention people in notes (they hear about it when you publish), standup answers, notes on contacts, goal check-ins, and the description of a card you're creating.
- A new email setting, **Mentions of you** (on by default), emails you when someone mentions you. Several mentions within 10 minutes come as one email, and it lists only things you can still open.
- Mention chips show the person's profile picture.
- Bold, italic and links around a mention are kept when you save.
- Card descriptions now use the same font as the rest of the app.

**A sidebar for every app**

- Every app now has a sidebar on the left: Search, Home, Inbox, and Notifications, then all your apps, then the timer, Settings, and your account. Switching apps no longer means going back to Home.
- Collapse it to a narrow strip of icons with the button at its top or with ⌘\ (Ctrl+\ on Windows and Linux). Nook remembers your choice on this browser. Windows narrower than 1280 px start with the strip.
- On a phone, the ☰ button at the top left opens the sidebar. A dot on it means something new is waiting in the Inbox or in Notifications.
- Each page's header is now one short row with the page's name and its own buttons, so the page starts higher. Contacts, Forms, Goals, Time, and the other workspace apps start about 90 px higher on a computer.
- Home no longer shows the row of app tiles on a computer, because the sidebar has them. On a phone the tiles are still there.
- Notes and Files keep their folder lists for now. Home, Settings, and Sign out moved from the bottom of those lists into the sidebar.

**Sections in the sidebar**

- The app you are in opens up in the sidebar to show its sections: People, Companies, Deals and the rest in Contacts; Timer, Timesheet, Reports, and Projects in Time; and so on for Forms, Goals, Standups, Bookings, Townhall, Tasks, and the Inbox. The section you are on is highlighted, also when you open a link straight to it.
- The small arrow beside an app shows its sections without leaving the page you are on, so you can go straight to, say, Contacts › Insights from Notes. Nook remembers which apps you opened this way.
- With a mouse, resting on an app in the sidebar shows its sections beside it. In the narrow strip of icons, resting on or tabbing to an app does the same; Esc closes it.
- Tasks lists your recently opened boards under My work and Views, and Collections your recent collections, up to eight each.
- The tab rows at the top of these apps are gone on a computer, so their pages start higher. On a phone the sections are one row you can swipe sideways, and the header says where you are ("Contacts · Deals").
- The Tasks and Collections lists start with one short line instead of a large title, and the Inbox and a goal's page show their title once.

**Folders and Settings in the sidebar**

- Notes and Files show their folders in the sidebar, under the app: All, Shared with me, then your folders nested inside each other, with counts. The small arrow beside a folder hides or shows its subfolders, and Nook remembers your choice. Drag a note or a file onto a folder there to move it, and use the + beside Folders to make one. The separate folder column is gone on a computer, so notes and files get about 230 px more room; on a phone the Folders tab works as before.
- Reports' folders, lists, Favorites, Unfiled, and Shared with me are in the sidebar too, with the same ⋯ menus and drag and drop. The reports list is 264 px wider. On a phone the folder button above the list opens the menu.
- In Settings, the sidebar lists Settings' own sections (Account, Workspace with the Bin, Team) in place of the apps; **Back to apps** at its top shows the apps again. Each section is 264 px wider.
- An open standup lists Rounds, Insights, and Settings under its name in the sidebar, and a form's header reads **Forms › Team feedback** instead of repeating the title on a second line.

**Card priority**

- A card now has a **Priority**: Urgent, High, Medium, or Low, or none. Pick it from the dropdown beside the card's dates; Urgent keeps its red flame, and High, Medium, and Low show as orange, yellow, and blue bars.
- Cards that had the **Urgent** flag now have the Urgent priority, and Urgent is no longer among the flags (Blocked, Needs review, and On hold stay). Older history still says "flagged this Urgent"; new changes read "set the priority to High" or "cleared the priority".
- Card faces, the list, the calendar, the timeline, and My work show the priority's icon before the flags; the table has a **Priority** column you can sort by. The list can be grouped by priority, and My work and views can be sorted by it.
- **+ Filter** on a board has **Priority** (pick several, or No priority); the filter stays in the link like the others. Links and saved views that filtered by the Urgent flag now show Urgent-priority cards.
- For integrations: the API and the MCP tools take and return `priority`; `flags: ["urgent"]` still works and sets the Urgent priority (deprecated). Migration **123** (`card_priority`) runs once on the first boot and converts the Urgent flags.

**Jump anywhere with ⌘K, and a sidebar of your own**

- Press ⌘K (Ctrl+K on Windows and Linux), or **Search** at the top of the sidebar, to jump anywhere: type a few letters of an app, a section ("ins" finds every Insights, "con ins" Contacts › Insights), a recent board, collection, or note, or a quick action such as Start timer. The last line searches your notes for what you typed. In Notes, ⌘K now opens this palette too; `/` still jumps to the notes search box.
- Press `?` to see every keyboard shortcut, including the ones of the app you are in. It is also in your account menu.
- Drag apps in the sidebar to put them in the order you like, or drop them in **Pinned** to keep them at the top. **Customize sidebar** (the ⋯ beside Apps, or your account menu) does the same with buttons and lets you hide apps, which is the same as turning them off in Settings → Modules. Home's app tiles on a phone follow your order.
- Your sidebar now follows you: the order, pinned apps, the narrow strip or wide sidebar, and the apps you opened are saved with your account and show up on your other devices after you sign in.

**Rename folders, and Chat in the sidebar**

- Notes and Files folders can be renamed: choose **Rename** in the folder's ⋯ menu in the sidebar (or press F2 on it), type the new name, and press Enter or click away; Esc keeps the old name. On a phone the ⋯ is on each folder in the Folders tab and in the ☰ menu. You can rename your own folders, but not Default or Attachments, and not a folder someone shared with you, even one you can edit.
- Agents with a key that can write drafts or files can rename your folders too, with the new `rename_folder` tool.
- Chat lists **New chat** in the sidebar, and **Audit** for the people who can open Chat's Audit log. Both are in ⌘K as well.
- Apps are listed A–Z by name in the sidebar, in ⌘K, on Home's phone tiles, in Customize sidebar, and in Settings → Modules. An order you arranged yourself is kept; **Reset to A–Z** in Customize sidebar goes back to A–Z and keeps your pinned apps.

**Fixes: final QA of the modules**

- **Open** on a goal, form, or townhall card in a note, and **Open in Bookings** after booking a colleague, open the page in the app again (they did nothing). Leaving a note saves it first; a module that is off shows its hint on Home.
- Team → **Book time**: the booking sheet opens whole over the page instead of clipped inside the member's row.
- Collections: choosing a team member or contact for a row lists the matches inside the sheet, above its buttons, and a click picks one (the list was cut off and clicks missed it).
- Insights charts in every module shrink when the window gets narrower instead of running off their cards.
- Goals → Periods: **Add period** twice in a row adds the next quarter instead of a copy, and a period name already in use is refused with a message saying so.
- Today → Storage says how many items are in the Bin instead of "Nothing in the Bin" when the Bin holds notes, cards, or boards.
- Home on a phone: app tiles show the icon above the name, so **Whiteboards** fits its tile.
- Report charts of counts step 0, 1, 2 instead of 0, 0.5, 1.

**Fixes: gaps between the modules plan, the docs, and the app**

- Today's Follow-ups **View all** opens the Contacts Follow-ups tab instead of People, and a submitted week's notification opens the project's Approvals tab.
- Standup Settings → Who can read it has a **Private answers** switch (owner and managers), saying who sees whose answers; editors who are not managers can no longer change it through the API.
- Settings → Notifications names every module notification: deals lost (Contacts), nudges (Standups), and responses a form's Notify people action sends you (Forms).
- Guests see Time once they are on a time project (tile, Today, and its Settings → Modules switch), and no longer see Contacts or Bookings, whose pages and API refuse guests.
- Calendar events as standup answer suggestions are listed as not built yet.

**Fixes: Standups and Contacts**

- A standup whose round run failed or was interrupted by a restart picks up again within 15 minutes instead of stopping for good.
- Blocked people are no longer asked, counted as missed, or a reason a standup's participant list can't be saved.
- Undoing a contact import removes only the companies that import created, not companies from other imports.
- Removing a pipeline stage that has deals moves them like a stage change: won/lost dates, lost reasons, stage history, and the deal's timeline.
- Merging contacts or companies moves the time logged on them.
- Restoring a company from the Bin whose domain another company now uses explains the clash instead of failing.
- Goal key results that add up deal value count one currency (the pipeline's or book's, or one you choose) instead of mixing currencies.
- Dragging a deal on a board filtered by Mine or search lands it where you dropped it.
- Contacts sheets (new contact, company, deal, import) fill the screen on phones.
- A note without a title reads "Note · Ada", not "Note · Note".
- A standup with no rounds yet shows when its first round opens.

**Time and Goals fixes** (audit 2)

- Saving a time entry or the running timer no longer unlinks it from a card you can't open, or trims its start to the minute.
- Budget alerts arrive once when a project crosses 80% and 100% of its budget, not again on every entry after you read them.
- People who see a worklog on a card, but not its private project, see "A project you can't open" instead of the project's name, color, and client (card Time section, summaries, CSV, and the time dataset).
- An MCP key limited to some projects can no longer stop a timer running on another project by starting one, and `get_time_for_item` totals only its projects.
- Week approvals show the same total that approving locks (each entry's local day); time logged ahead for tomorrow no longer counts as today's.
- A goal carried over to the next period counts once in its parent's progress; closing a goal or a period uses up-to-date automatic key results.
- Project managers see amounts and currency for everyone's entries on their projects in the time dataset (reports), not only their own.
- New goals start in the current period (also over MCP when no period is given); the New goal sheet's Start and Due fields line up.

**Book time with a colleague**

- The Team page shows **Book time** beside each colleague who has a booking type you can book (shared with you, or on their public booking page), and **Book time with <name>** on their profile. With one type it opens the booking sheet right away; with several, pick one first. Choose a length and a time, answer the type's questions, and it's booked as you, without leaving Nook.
- Agents and MCP clients can ask which colleagues they can book time with (`list_bookable_types`).

**Bookings fixes**

- Outside calendars: repeating events are read correctly when they repeat on other weekdays than the first one, on days of the month (the 1st and 15th, the last day), on every Monday of a month, or yearly on the 4th Thursday of November, and a series ending on a given day no longer adds one more day west of UTC.
- A booking that was refused (the time was just taken, an answer to fix) can be tried again right away, on the booking page and the manage page.
- A request waiting for the host's approval no longer offers "Add to calendar"; the calendar file comes once it is confirmed, and its event id no longer reveals Nook's internal id.
- Rescheduling works after the host changed the type's lengths; a moved booking counts once in round robin and in Insights (no longer as a cancellation); a booker can cancel only before the start; agents can't book a hidden type they don't own.
- A new Bookings profile and its working hours start in your browser's time zone instead of UTC; all-day events from outside calendars block the days in your schedule's zone; today's mark on the booking calendar is a whole ring.

**Audit fixes: Forms, Townhall, public pages**

- **Anonymous stays anonymous**: anonymous townhall questions and anonymous form responses no longer record who sent them in the audit log or server log, and a named question can no longer be matched to the same person's anonymous ones. Anonymous form exports, response lists, and date filters work by the day only.
- **Townhall audience page**: a whole room behind one network can load and follow a live session; a busy moment retries instead of leaving the page on "Loading…"; names typed by outside participants show as "Name · guest".
- **Public forms**: a refused submission (a missing answer, already responded) can be sent again without reloading; a response limit reached from a public link closes the form like any other close; the public time-poll grid shows members by first name only.
- **Fixes**: the townhall list no longer repeats or skips sessions when paging past live ones; recap upvote totals leave out questions still waiting for review.
- **Polish**: tapping a public poll right after it opens counts the vote (no more silent "too fast"); Forms sheets fill the screen on phones; the form editor's question count no longer wraps; opening a form's results you were only asked to answer explains that and links to the form; the Townhall Invite QR code is of the link shown beside it.

**Collections**

- **Team member and contact fields**: collections can have a Team member or a Contact field; pick someone in the cell or row panel, filter by them, sort by member name, and import or export them by name or email. Someone who can't read a contact's book sees "A contact", never the name. Contacts' custom fields of these types now show names in tables and on records, and a contact field searches the whole book. MCP tools take an id, email, or name and return names.

- **Fixed**: starting a standup round, removing a key result, deleting a time entry, moving a form or contact to the Bin, and other one-click actions no longer fail with "Content-Type must be application/json" (D1180).
- **Fixed**: Insights charts use the app's theme for labels and axes, show goal health in its own colours, count in whole numbers, and show every rating from 1 to the top of the scale (D1181, D1182).

**Workspace modules working together** (Wave 3)


- **Standups and Goals**: a goal update question shows your goals' key results; numbers you type become goal check-ins when you post. Closed rounds can be added to a note of your choice and published. Cards you logged time on show up in "What did you get done".
- **Tasks, Contacts, and Goals**: finishing a card made from a contact or deal logs "Task done" on it; key results that count a board's cards update within seconds of a move; a board shows the goal it contributes to in its header.
- **Forms and Contacts**: a new "Create a deal" response action (pipeline, stage, value from a number answer, the respondent as its contact); form responses appear on the contact's and deal's timeline.
- **Agents**: agents can propose new contacts and deals, updates, logged calls, goal check-ins, new forms, and townhall questions; you approve them in the Inbox.
- **Time and Bookings on records**: goals, contacts, companies, deals, and bookings show the time logged on them, with Start and Log time; contact, company, and deal pages list their bookings and copy a booking link prefilled with the contact's name and email.
- **Sharing**: Goals, Standups, Forms (who sees results), Contacts books, Time projects, Bookings types, and Townhall sessions all use the same Access sheet as notes and boards; booking types can now be shared.
- **Mail and reminders**: booking confirmations and new times attach a calendar file that updates in place; a finalized time poll emails outside voters the chosen time as a calendar file; Townhall reminders also arrive by email; goal check-in reminders arrive Monday 09:00 in each owner's time zone.
- **Embeds**: notes and card descriptions can embed a goal or a townhall session; `/` Goal, Townhall, and Booking link let you pick which one. Today's empty-section lines no longer split into narrow columns.
- **Docs**: the docs site and docs/USING.md have "Using Nook" sections for Forms, Time, Goals, Standups, Contacts, Bookings, and Townhall, with screenshots, plus how the modules connect, the public pages and their admin switches in Settings → Workspace, and the modules' MCP tools.

- **Reports on This workspace**: **Edit widget** (the pencil on a block, or its ⋯ menu) opens the widget builder on what the block shows; change the measures, grouping, time range, filters, or chart type, preview it, and save it in place as a new version with Undo. Widgets the builder cannot show open in the JSON editor instead.

**Goals**

- **Goals with key results**: company, team, and personal goals aligned in a tree, in periods (Q1 2027) or with their own dates; key results as numbers, percents, money, done/not done, or milestones, rising, falling, or staying within a bound, with weights. KPIs keep a number healthy without an end date.
- **Automatic progress**: a key result can count done cards (or estimate points or hours) of a board, saved view, filter, sprint, tag, or epic, as its owner sees them; other modules add their own sources. Progress rolls up to the goal and to the goals it aligns to.
- **Check-ins**: health, confidence, a note, and new values in one sheet; weekly, fortnightly, or monthly reminders; a progress chart against the ideal line; comments and history on every goal.
- **Views and work**: Tree, List, Timeline, Mine, and Insights; link cards and other work to a goal, and see a card's goals in the card itself. Close goals as achieved, missed, or dropped, or carry them over to the next period. MCP tools for agents (`list_goals`, `get_goal`, `create_goal`, `check_in_goal`, `get_goal_tree`, …).

**Standups**

- **Standups** (`/standups`): daily standups, weekly updates, retros, and anonymous pulse surveys from templates, on weekdays at a time in each person's own zone (or one zone), with a deadline, a reminder, nudges, and "Start a round now". Answer from the round, Today ("Standups due"), a notification, or MCP; the answer sheet suggests the cards you finished or are working on, offers "Same as last time" and "No blockers", and is one question per step on phones.
- Card keys in answers become chips; blockers link the cards and flag them Blocked (when you can edit them), with card history and an "Unblock" offer next time. Rounds show participation, blockers on top, mood, and answers by person or by question, with reactions and threads; the team feed filters by standup, person, words, and blockers. Insights, round summaries (inbox, optional email), datasets, search, MCP tools, and the Bin.

**Bookings** (lane BOOK): booking pages people outside the workspace can use (`/p/book/<you>`), booking types with lengths, buffers, notice, limits and date ranges, weekly hours with date overrides in any time zone, busy times from Nook calendars and outside ICS calendars (Google/Outlook secret addresses), round robin and collective team types, manual approval, intake questions, confirmation and reminder mail with Add to calendar and a reschedule/cancel link, the booker saved as a contact, the event on your calendar, an optional prep card, Insights, and MCP tools.

**Contacts (new module)**: contact books shared like other containers; people and companies with custom fields (including team member and contact fields), dedupe by email and domain, duplicate finder and merge; deals on pipelines with stage probabilities, a drag-and-drop board with totals and weighted totals, rotting deals, won/lost reasons; a timeline of notes, calls, meetings, and emails with linked cards and comments; follow-up reminders and tasks; lists and saved views; CSV import with mapping, duplicate handling, and undo; CSV and vCard export; Insights (pipeline, win rate, stage conversion, activity); search, Today, goal progress sources, and 27 MCP tools.

**Time** (new module): a one-click timer in every header (Alt+T; one per person, it survives reloads and other devices), timers and worklogs on Tasks cards (time against the hours estimate on the card, its face, and the Timeline), manual entries with typed durations, a keyboard-first week timesheet with approvals that lock a week, projects with clients, rates, and budgets, reports by project, client, person, work item, or tag with rounding and CSV, reminders, and MCP tools (`start_timer`, `log_time`, `time_summary`, …).

**Townhall** (new module)

- All-hands and AMA sessions: people ask before and during the meeting (named, or anonymously when the host allows), upvote, and reply; hosts review, approve, hide, merge duplicates, star, pin the current question, and mark questions answered.
- Live polls (single and multiple choice, word cloud, rating, open text) with results that update as people vote; a high-contrast presenter view with a QR code to join; an audience link for people without an account (public pages policy).
- After the session: a recap (answered and open questions, poll results, attendance) to download or post as a note, and open questions turned into cards. Reminders, notifications, Insights, and MCP tools (`list/get/create` sessions, ask, upvote, moderate, launch and close polls, export the recap).

**Forms, polls, and find a time** (new module, Forms)

- Build forms with every question type, sections, logic, endings, a live preview, and **Publish changes** (old responses keep their questions); share with the workspace, chosen people, or anyone with a public link (QR code, light public page, bot checks, optional email code); results with per-question charts, a responses table, one response with comments, filters, and CSV export; actions turn responses into cards, contacts, or notifications.
- Quick polls (live results, anonymous or named, results after voting or after close) and find-a-time polls (yes / if need be / no, best slot, pick a time to create the event); both embed in notes (`/poll`, `/form`) and work over MCP and REST.

**Friendly, shareable URLs**

- **Cards and boards**: the address bar shows `/tasks/KAN-1` for an open card (dialog or full page, `/tasks/KAN-1/full`) and `/tasks/KAN` for a board, keeping the board's view in the query when it is not the default. Old `/tasks/<id>/card/<id>` links, board ids, old card keys of moved cards, and a board's former code still open and turn into the current URL without an extra history entry.
- **Notes**: `/notes/<folder>/<title>-<shortid>` (`/notes/engineering/release-checklist-3f9x2ab01k`; no folder segment for a note in no folder). Renaming the note or its folder updates the URL in place; a stale or wrong title, a missing folder, and old id links still open the note.
- **Files, whiteboards, collections, reports**: `/files/<name>-<shortid>`, `/whiteboards/<name>-<shortid>`, `/collections/<name>-<shortid>` (views and rows below it), `/reports/<title>-<shortid>`.
- **Links in mail, the Inbox, and MCP tool results** use the friendly forms. Vault items, chats, calendar events, and Team pages keep their ids on purpose.
- **Privacy**: a link you cannot open behaves exactly like one that does not exist; the server log records app pages without their titles. API: `GET /api/links/:kind/:ref`; `short_id` on notes, documents, collections, and reports (migration 083).

**Tasks: card keys and moving cards between boards**

- **Card keys.** Every board has a short code (MYT) and every card a key (MYT-12), shown in the card header (click to copy), on cards, and in the list and table views. New board suggests a code from the name; the owner changes it in Board settings, and old keys keep working.
- **Short links.** `/tasks/MYT-12` opens the card; Copy link and clicking a card's key both copy it. Card search finds a card by its key, and MCP tools take a key wherever they take a card id.
- **Move to another board…** from a card's Move sheet: the card keeps its comments, files, people, and links, takes the new board's tags by name, leaves its sprint and parent, and gets a new key (the old one still finds it). MCP: `move_card_to_board`.

**Tasks: start dates**

- **Start dates**: a card can have a start date, with an optional time, next to its due date (the same picker, same time zone rules). The start must be on or before the due date.
- Cards, lists and tables show the range ("Nov 12 → Nov 15"); the board calendar spans a card from its start to its due date, and dragging it moves the whole range.
- Filter by start (`start:`, or **Start** in + Filter) and sort by start. MCP `create_card` / `update_card` take `startOn`, `startTime`, `startTz`; cards carry `start_on`, `start_time`, `start_tz`, `start_at`.
- **Timeline view**: a board's cards as bars from start to due date over a scrolling day grid, with Week / Month / Quarter zoom, Today, weekends and today marked, and grouping by column, assignee, tag, flag, parent or due. Drag a bar to move it, drag its ends to change the start or due date (the start can't pass the due date), Alt+arrows from the keyboard, or click an empty row to schedule a card. Saved views can open in it (MCP `save_view` takes `layout: "timeline"`).

**Tasks: card activity**

- **Card activity history**: who created a card, renamed it, edited the description, moved it, changed assignees, due date, tags, flags, parent, level, relations, sprint, or files, and when it was archived, binned, or restored, shown between the comments ("Ann moved this from **To do** to **Done** · 10 days ago"). Changes made through MCP, the REST API, or an agent are recorded too and say so; quick repeat edits of one field are one entry.
- The Comments header has an **Activity** switch and a **Newest first / Oldest first** button, remembered per person in this browser.
- MCP and REST: `get_card_activity` reads a card's history, paged.
- The history also records start date and estimate changes, and a move to another board ("moved this card from **My tasks (MYT-2)** to **Roadmap (ROA-2)**", with any tags it lost); a moved card keeps its history.

**Tasks: card estimates**

- **Estimates on task cards**, chosen per board in **Board settings → Estimates**: Off (the default), Story points (Fibonacci 0, 1, 2, 3, 5, 8, 13, 21, or any number), or Hours (like 1.5). The board's owner or a manager sets it.
- The card shows an **Estimate** field (chips for Fibonacci, a number with "pts" or "h" otherwise); cards, list rows, and a sortable table column show "5 pts" or "3h"; column headers show the total of their cards; the sprint bar adds "13 of 21 pts done · 8 pts left".
- Changing the setting never rewrites estimates: Off hides them, turning it back on shows them, and points ↔ hours keeps the numbers (Board settings warns that they are not converted).
- `has:estimate` in task filters. API, REST v1, and MCP (`create_card`, `update_card`, `list_cards`, `get_card`) carry `estimate`; refusals are `ESTIMATES_OFF` and `ESTIMATE_INVALID`.

**Upgrading**

Back up first with `./scripts/backup.sh --force`. 32 migrations run once, in order, on the first boot, and can only be undone by restoring that backup. They add tables, columns, indexes, search indexes and triggers; the backfills are the only steps that touch existing rows:

- **Tasks:** 079 (`board_keys`) gives every board a code from its name and numbers every card in creation order; 080 (`card_start_dates`) adds start dates; 081 (`card_activity`) creates an empty history table, so cards have no history from before the upgrade; 082 (`card_estimates`) adds estimates, off on every board; 123 (`card_priority`) adds priority and turns every card flagged Urgent into priority Urgent (the `urgent` flag is still accepted by REST and MCP).
- **Friendly URLs:** 083 (`short_ids`) adds a short id to notes, files, whiteboards, collections and reports, with a backfill. Old links keep working.
- **Workspace modules:** 085–089 (shared foundations: workspace words, work links, item activity and comments, the question engine, people and companies, schedules and public pages), 090–091 (Forms), 093–094 (Time), 096–097 (Goals), 099–100 (Standups), 102–104 (Contacts), 106–107 and 112 (Bookings), 111 (goal check-ins from standups), 113 (Reports on "This workspace"), 115–116 (Townhall; 116 re-salts named askers, so a public participant can't withdraw a named question asked before the upgrade), 120 (Time budget alerts fire once per crossing), 155 (module sharing in the digest) and 160 (`public_townhall`, a separate switch that copies the current public-forms setting, so nothing changes on upgrade).
- **Sidebar:** 122 (`sidebar_preferences`) adds one nullable column so the sidebar layout follows you across devices.

Migration numbers 084, 092, 095, 098, 101, 105, 108–110, 114, 117–119, 121 and 124–154, 156–159 are unused; the gaps are expected. No new settings and no new dependencies. Public pages (`/p/…`, for forms, booking pages and Townhall audience links) are **on by default**: anyone with a link can use them once someone publishes one. An admin can turn each off in the workspace settings before people start publishing. Pull, rebuild with `APP_VERSION=0.48.0`, and restart.

## v0.47.0 — 2026-10-24

**Task views**

- **Group lanes by assignee, tag, sprint, due date or board**; dragging reassigns, retags or replans (a missing tag can be created on drop). Lanes say why they can't take a card.
- **Swimlanes** (rows by assignee or epic on boards; by assignee or board across boards), with drag across rows, a + per cell, and Alt+arrows.
- **Pinned views**: a board's owner or manager pins views for everyone and orders them. Board views can keep their own collapsed columns; "Show all levels" is saved per person. Add a card from a lane.
- MCP: `save_view`; `list_views` includes pinned views. `scripts/dragSmoke.ts` checks real drags before a release.

**Report filters**

- Remove filter for text, number-range and date-range filters; Add filter offers number ranges (exact for large integers); DateTime filters count days in the report's zone, and a zone change proposes the fix.
- Narrow by works with simple expressions; Save as report default offers a one-click fix when a design rule blocks it. MCP `list_report_views`.
- Fixed: older KPI tiles no longer block every filter add or removal.

**Providers and backups**

- Provider kind (OpenAI-compatible, Anthropic, Voyage AI) for any address, e.g. a proxy.
- `LOCAL_EMBEDDINGS_VARIANT=english`: a lighter local model (~255 MB instead of ~780 MB; image `LOCAL_EMBEDDINGS_MODEL=english` is 100 MB smaller).
- `BACKUP_S3_OBJECTS=copy` puts the bucket's files in each archive; backups stream their manifest (27 MB peak at 200,000 files); `restore --from-dir`; Litestream compaction levels.

**Upgrading**

- Migration **078** (`task_view_pins`) runs once on the first boot; quick. **Back up first** (`./scripts/backup.sh --force`). See [Upgrading to 0.47.0](docs/OPERATIONS.md#upgrades).

## v0.46.0 — 2026-10-23

**Task views work like boards**

- **A view of one board is that board**, with its real columns, collapse, drag, WIP limits, add card and the card dialog. It opens at `/tasks/:board/views/:view`, and old view links redirect there.
- **Saved views inside a board**: a "View: All cards ▾" picker on the board header, and Save view… / Save / Discard in the filter bar.
- **Views across boards** show the boards' real columns merged by name (or the three states, as a toggle). Dragging a card moves it to that column on its own board; a lane that can't take it dims and says why.
- **Collapse lanes in every view** and in My work, saved per person.
- MCP: `list_views` returns `board_id` and `lanes`; `move_card` accepts a `state` or `columnName`.

**Boards**

- **Column status icons**: a coloured icon before each column name shows Backlog, To do, progress through the In progress columns, and Done.
- **Archived cards no longer count toward the 1,000-card cap.** "Show archived cards" loads the latest 200, with Show more. A board holds at most 10,000 cards in all, archived ones included.

**Upgrading**

- Migration **077** (`task_view_prefs`) runs once on the first boot; quick. **Back up first** (`./scripts/backup.sh --force`). See [Upgrading to 0.46.0](docs/OPERATIONS.md#upgrades).

## v0.45.0 — 2026-10-23

**Backups**

- **Online backups**: the server snapshots the database while running (no downtime), checks it, and packs it with the data folder; schedule and retention in `.env` (`BACKUP_INTERVAL`, `BACKUP_KEEP`), kept on disk, in S3 under `BACKUP_S3_PREFIX`, or both.
- **Litestream**: continuous replication of the database to S3 with point-in-time restore (`LITESTREAM_ENABLED=true`).
- **Restore drill**: a scheduled and on-demand check that a backup really restores; `backup-admin restore` for recovery. **Settings → Backups** shows it all, with Back up now; admins are alerted on failures.

**Tasks**

- **Collapse a column** to a narrow strip with its count (per person).
- **Filter bar**: "+ Filter" and search stay first; applied filters follow.
- **Archive**: cards in done columns auto-archive after 30 days (per board, on by default, including existing boards), or by hand with Undo; hidden from the board, never deleted; "Show archived cards" brings them back. MCP `archive_card`, `unarchive_card`.

**Vault keys**

- **Edit can add access** with your password: more vaults or environments, higher levels, protected environments, and values over MCP (with its own confirmation), with a security mail and bell notice.

**Docs site**

- Opens on what Nook does and its apps; release notes moved to their own page.

**Fixes**

- Collections → New collection: template rows no longer overlap on phones. Tasks' card sheet on phones no longer has a blank gap.

**Upgrading**

- Migrations **074** (task archive and column view state; every board gets auto-archive at 30 days, and done cards already older than that are archived on the first sweep — restorable; see the upgrade notes to turn it off) and **076** (vault key settings guard). **Back up first** (`./scripts/backup.sh --force`). The image grows by about 39 MB with Litestream (`LITESTREAM=skip` to leave it out). See [Upgrading to 0.45.0](docs/OPERATIONS.md#upgrades).

## v0.44.0 — 2026-10-22

**Claude, Voyage AI and local embeddings**

- **Claude (Anthropic) endpoints just work**: Nook sends Anthropic's headers itself, reads its models list, and Test tool calling reads "Tool calling works (auto)" when forced tool choice is refused.
- **Voyage AI** as an embeddings-only provider, and **Local embeddings**: a multilingual model built into Nook (no outside provider; `LOCAL_EMBEDDINGS_MODEL=skip` builds without it).
- **Knowledge bases without embeddings**: keyword-only bases when no provider embeds; Change embedding model moves a base to vectors later. Providers say what they can do (chat, embeddings).
- **One adapter per provider kind**; OpenAI's requests are pinned to v0.43.0 by golden tests.

**Chat agents use data sources**

- An admin opens a report data source to chat agents; an agent's owner picks it; the agent searches the schema and runs guarded SELECTs. Results show as a table in the chat (CSV, SQL, **Turn into a report**). Never over MCP or keys; tools outside Nook ask first after data was read.

**Reports**

- **Lists**: personal or shared, ordered lists of reports from any folder; a list never grants access.
- **Duplicate report**: a copy you own, without sharing, schedule or history.
- **Filters**: linked filters (choices follow earlier filters), table sort and contains, saved views and "my default view", number ranges, exclude, text contains, Add filter on dates, and readers' filter changes run side by side (4.9 s → 0.3 s for four readers).
- A new section lands exactly where it's placed; a change to one block reads only its doc; "New" docs clear after a change reads them.

**API keys**

- **Edit can add permissions** (with your password), every dropdown works, and a security mail and bell notice say when a key gained access.

**Upgrading**

- Migrations **068** (report lists), **069** (filter views) and **073** (agent data sources) run once on the first boot; quick. **Back up first** (`./scripts/backup.sh --force`). The Docker image grows by about 157 MB with the local model (`LOCAL_EMBEDDINGS_MODEL=skip` to leave it out). See [Upgrading to 0.44.0](docs/OPERATIONS.md#upgrades).

## v0.43.0 — 2026-10-22

**Several docs per report**

- **New report takes up to 8 docs**, in order, mixing Nook notes and files (PDFs too) with docs behind a tool server such as Outline. Generation reads them all and shares the prompt fairly; a long doc gets its outline and opening, and the AI can read the rest.
- **Doc settings** adds, reorders and removes docs; "Doc changed" names the doc. Regenerate re-reads every doc; scheduled refreshes never read docs.

**Changes**

- **"Add a new section"** in the About menu, placed after a chosen block or at the end. The AI may only add there; anything else is refused.
- **Docs on a change**: attach up to 4 Nook notes/files or Outline links; the AI reads them, and on Apply they join the report's docs.

**Edit a report by hand**

- **A trash icon on every section** (charts, KPIs, tables, text, section headings) for owners, with a confirm and **Undo**; also in each block's ⋯ menu.
- **Edit SQL in Inspect** (owners): an editor with **Run preview** (the filters on screen, the rows, and which charts would lose a column), then Check and save as a new version, with Undo.
- **Suggest an edit** (comment level): the same editor and preview; the suggestion lands in the owner's Changes as a ready proposal with the SQL diff and before/after. MCP: `suggest_report_query`.

**Dynamic filters**

- **Only touched queries re-run** when a filter changes, and blocks a filter doesn't reach say "Not filtered by Country".
- **+ Filter** (owners): pick a column from the tables the report reads and see sample values; the AI wires it into the queries that read that table, and Nook checks every changed query still returns exactly the same results with "All" before the proposal reaches you. **Remove filter** works the same way, in the app. MCP: `add_report_filter`.
- **Click to filter**: click a bar, slice or table row to filter the rest of the report (the clicked chart highlights; Back undoes it). On a phone, a tap shows a **Filter by …** button.
- **More date presets**: yesterday, this week, last week, last month, last quarter, year to date, last 12 months.

**Fixes**

- Bar value labels no longer collide on phones (they drop the unit, compact, or hide).

**Upgrading**

- Migrations **064** (`report_docs`), **065** (`report_query_suggestions`) and **066** (`report_filters`) run once on the first boot: new tables and columns, and existing reports' doc links copied into `report_docs`; quick at any size. **Back up first** (`./scripts/backup.sh --force`). See [Upgrading to 0.43.0](docs/OPERATIONS.md#upgrades).

## v0.42.1 — 2026-10-16

**Fixes**

- Settings → Report owners: going Forward back into the section reopens a later page's Owners sheet with the report's title instead of "Report" (the owners API now returns the title to owners and admins).

**Report eval**

- `scripts/reportEval.ts` falls back to the model your Nook already has in Settings → AI (the report generation model, else the default provider) when `REPORT_EVAL_*` is not set, sends OpenAI the parameters it expects (`max_completion_tokens`, full `tool_choice`), and stops after the first case when the provider refuses the key.

**Upgrading**

- No migration and no new settings. Pull, rebuild with `APP_VERSION=0.42.1`, and restart.

## v0.42.0 — 2026-10-15

**PDFs everywhere**

- **A PDF in Files can be a report's doc**: "Pick from Nook" in New report offers PDFs (labelled "PDF"), and generation reads their text layer.
- **`read_attachment_text`** (MCP) reads PDF attachments, returning `pdf: {pages, pagesRead, truncated}` like `read_document_text`.
- **Scanned PDFs say so**: a PDF with no text layer returns "This PDF has no text layer (scanned?)" instead of empty text, and is left out of "Pick from Nook". OCR is not planned.

**Reports**

- **`search_report_options`** (MCP, `reports:read`): agents look up a filter's values past the first 200, with the same access check and rate limit as the app's search box.
- **Settings → Report owners pages** with "Load more" (and `cursor` on the API and `list_unmanaged_reports`), and the "Nobody can manage" list is about 7× faster at 50,000 reports.

**Changed behaviour**

- `read_document_text` on a scanned PDF now returns an error (NOT_TEXT) where 0.41.0 returned empty text.

**Upgrading**

- No migration and no new settings. Back up first (`./scripts/backup.sh --force`), pull, rebuild with `APP_VERSION=0.42.0`, and restart.

## v0.41.0 — 2026-10-15

**Reports**

- **The SQL console runs saved queries with parameters**: each `{name:Type}` placeholder gets a typed input (a date picker for `Date`, an array literal for `Array(String)`), prefilled from the values on screen when opened from Inspect, and bound safely as `param_<name>`.
- **Search filters with many values**: a filter whose list stops at 200 choices now searches ClickHouse as you type.
- **Settings → Report owners** (admins): reports nobody can manage (owners blocked, guests, viewers or gone) and reports you can't open, with **Manage owners** to add one (audited). MCP: `list_unmanaged_reports` (admins).
- **Owner tags**: the Share sheet tags owners who are now Blocked, Guest or Viewer, and the owners API returns each owner's `state`.
- **Faster report lists at scale**: the Owner and Favorites filters stay under ~14 ms a page at 50,000–200,000 reports (they took up to ~100 ms).

**Files**

- **PDF text is searchable**: the full-text index reads the text layer of PDFs (up to 16 MiB and 300 pages, in a worker thread), and existing PDFs are read again in the background after the upgrade. `read_document_text` returns a PDF's text too.
- **`search_documents`** over MCP and REST (`files:read`): ranked results with snippets, only from files the key can read.
- **Clearer counts**: when only file text matches, the header says "4 in file text" instead of "0 of 4 files".

**Fixes**

- Line-chart end labels no longer clip at the card edge (on phones and on wide screens), and the maximum's label stays visible.
- "Updated N min ago" follows the filter set on screen.
- KPI titles wrap between words on phones; a narrow horizontal bar chart no longer crowds its axis numbers; the Inspect tabs line up with the content.
- The phone folder switcher shows a star for Favorites.
- Settings → Report data sources: Forward reopens the data source sheet after leaving the section.

**Upgrading**

- No migration and no new settings. Back up first (`./scripts/backup.sh --force`), pull, rebuild with `APP_VERSION=0.41.0`, and restart. After boot, the background indexer reads existing PDFs' text once.

## v0.40.0 — 2026-10-15

**Interactive reports**

- **Parameters on a report**: a date range (presets that resolve in the report's time zone and say so, e.g. "Last 30 days (IST)", plus a custom range), filters whose choices are drawn from the data (e.g. Route), and number and text inputs, in a control bar at the top of the report (a Filters sheet on phones).
- **Changing a value re-runs the report**: values are bound safely as typed ClickHouse parameters (`{period_from:Date}`, `{routes:Array(String)}`), never pasted into SQL; undeclared or mistyped placeholders are refused.
- **Values live in the URL**, so a link opens the same view and Back and Forward keep them. **Reset to defaults** returns to the report's own values.
- **Anyone who can read the report can use them** (viewers too); results are cached per set of values, and Refresh all and schedules run the defaults.
- **The AI adds parameters** from the doc when it generates a report, and **Changes** can add, update or remove them; Versions diff them.
- **Inspect shows the bound values** of each block's query.
- **MCP**: `get_report`, `get_report_block` and `refresh_report` accept parameter values.

**Smarter chart choice**

- **A data-shape advisor** suggests the chart kinds that fit each query's result (funnel, cohort heatmap, gauge or bullet, sankey, histogram or boxplot, waterfall, calendar, facet).
- **A kind check** against each block's intent, plus a one-time hint when most charts are bar or line but the data fits a more specific kind.
- **5 new eval cases**: funnel, cohort heatmap, quota gauge/bullet, latency spread, and plan flow sankey.

**New setting**

- **`REPORT_TIME_ZONE`**: the time zone report date presets resolve in when a report has no schedule.

**Fixes**

- On a line chart whose highest point is its first, the value label no longer covers the top y-axis label.

**Upgrading**

- Migration **063** (`report_parameters`) runs once on the first boot: new tables plus one column (`report_results.params_json`); nothing is copied or rewritten, so it is quick at any size. **Back up first** (`./scripts/backup.sh --force`).
- **`REPORT_TIME_ZONE`** is optional: a report's dates use its schedule's zone, then this setting, then the server's zone. See [Upgrading to 0.40.0](docs/OPERATIONS.md#upgrades).

## v0.39.0 — 2026-10-15

**Report organization**

- **Favorites**: star (★) any report you can open, on its row or its header, and find them under **Favorites** in the Reports nav. A favorite is your own shortcut, never access: it drops out when you lose access to the report.
- **Filters in the URL**: filter the Reports list by owner, status, data source and schedule; the filters live in the address, so a filtered list can be bookmarked, shared, and reopened with Back and Forward. On a phone the filters open in a bottom sheet.
- **Search and paging**: search report titles, and the list pages through hundreds of reports (Load more and infinite scroll).
- **Several owners per report**: the **Owners** section in Share lists them; owners and admins add owners, and remove them in the app only (never the last one). Each row shows your level on the report.
- **One shared folder tree** for the whole workspace: any member creates folders; only admins rename, move, reorder or delete them. Folders only group reports: access stays on each report.
- **Blocked users' reports are handed over**: when the last owner of a report is blocked or demoted, the report passes to an admin.

**Files**

- **Full-text search over file contents**: Files indexes the name of every file and the text of text files (up to 1 MiB). Files search gains an **In file text** section with highlighted snippets, global search a **Files** facet, and **Pick from Nook** in reports ranks its matches.

**Reports**

- **Inspect reopens on Forward** after you leave the report page with Back, on the tab it was showing.

**Team**

- **New accounts default to member**: `SIGNUP_ROLE`, Google sign-in, and the pre-selected role on a new invite. Existing accounts keep their roles.

**Fixes**

- Inbox "expires in" counts local calendar days, so a proposal expiring tomorrow morning no longer reads "expires today" late in the evening.

**Development**

- More reliable tests (the report scheduler and REST parity reads), and Vite resolves the Excalidraw fonts through the package rather than the working directory.

**Upgrading**

- Migrations **060–062** run once on the first boot. **Back up first** (`./scripts/backup.sh --force`).
- **060** adds the Files search index; the server builds it in the background after boot (in small batches, never blocking startup). Until it finishes, "In file text" may miss older files and Pick from Nook uses its previous scan.
- **062** rebuilds `report_folders` into one shared tree (every folder, its place and the reports in it are kept) and copies each report's owner into the new owners list.
- **`SIGNUP_ROLE` now defaults to `member`**. To keep the old behaviour, set `SIGNUP_ROLE=guest` in `.env`. See [Upgrading to 0.39.0](docs/OPERATIONS.md#upgrades).

## v0.38.0 — 2026-10-15

**Analytics reports (new Reports app)**

- **Reports from a doc**: pick a doc and Nook's AI writes the report from it: an Outline page or any MCP doc server added in Settings → AI → Tool servers, or a note or Files text document in Nook itself (paste any Nook link, or "Pick from Nook", which also searches the text of Files documents; it is read with the owner's live access). Long docs are read in sections, and you can tick read-only doc tools so the AI may follow linked pages; "Doc changed" also watches the linked pages and searches a run read, names the page that changed, and re-reads the metrics defined on it.
- **ClickHouse data sources**: admins add them in Settings → Report data sources, with **Test connection**, the databases a report may read (an allowlist), and a schema catalog that syncs tables and columns so the AI and the Schema browser know what exists.
- **SQL guard**: every query is checked against ClickHouse's own query tree before it runs: a single `SELECT` on allowlisted tables (`FINAL` included), no table functions such as `url()` or `s3()`, run read-only with a row limit and timeouts.
- **Report folders**: a left nav of folders on the Reports home (nested up to three levels), report rows you drag or **Move to…** a folder, folders you drag to nest or reorder, and **New report** or **Generate from a doc** straight into a folder. Deleted folders go to the Bin for 30 days; their reports move to Unfiled and come back on restore.
- **Generation with a planner**: the AI writes a plan of todos and works through them, running queries to check its numbers before it submits the report; the live step log groups each step under its todo. A report names itself from the doc unless you typed a title.
- **Metric catalog and the Metrics view**: the metrics a doc defines are extracted once per doc version, plan todos and SQL are held to them, the owner can edit them in **Metrics** (each edit is a version), and "Doc changed" names the metrics that changed.
- **Checks on the numbers**: result sanity checks (join fan-out, KPIs that should reconcile with their breakdown, coverage, units) and ClickHouse repair hints from the schema catalog (including FINAL for collapsing engines) go back to the AI once, so it can fix the query before saving.
- **Fallback model**: Settings → AI can name a fallback model for reports that gets one more attempt when the report model ends without a saved report; each block records the model that wrote it, and Runs lists every model a run used.
- **The Ledger theme and every chart kind**: KPI, line, bar, pie, scatter, table, heatmap, calendar, funnel, gauge, treemap, sankey, boxplot, histogram, waterfall, combo and bullet, with stacks and small multiples, drawn to the same design rules on a phone and a desktop.
- **"How was this built"**: Inspect on any block shows its SQL, the mapping, and where it came from in the doc, with **Open in console**; the SQL console and Schema browser are in ⋯.
- **Refresh and schedules**: Refresh all or one block, or a schedule (hourly, daily, weekdays or weekly, in the report's time zone).
- **Changes**: comment on a report or a block in plain words; the AI answers with a proposal you apply or reject, and every applied change is a numbered version.
- **Versions**: who made each version and how (generated, an applied instruction, a manual edit, a rename, a restore), a structured diff with the changed SQL words marked, compare any two, a read-only view of an old version, **Run with today's data** on it, and a confirmed restore.
- **Runs**: each refresh, generation and change is kept with its step log and timings.
- **Sharing**: private, chosen people and groups (view or comment), or everyone; **Share** copies the link.
- **MCP tools** for agents and keys with the `reports` scope: list, read, create, refresh, schedule, comment, apply or reject proposals, and read the metric catalog.
- **Report model**: Settings → AI can set a separate provider and model for generation and changes.

**Agents**

- **Nook's own tools without a linked key**: agents reach Nook's tools through a hidden internal key per person (read scopes, writes only as Inbox proposals), on by default and switchable per agent and by admins.
- **Tool servers sync by themselves**: on save, daily in the background, and on first use.
- **Providers that only offer `tool_choice: auto`**: a text answer is nudged (at most twice) toward the submit call, and malformed tool arguments are repaired.
- **GPT models that refuse tools at their default reasoning** get a compatible `reasoning_effort` automatically.

**Operations**

- **Structured server logs**: one line per event with a scope, request id and route template, `pretty` or `json`; secrets are never logged. New settings `LOG_LEVEL` (default `info`), `LOG_FORMAT` (default `pretty`) and `LOG_SLOW_MS` (default `1000`). The app's polling requests now log at `debug`.

**UI**

- Reports use their own button spec (one line, padded, 44 px targets on a phone). Every other screen keeps its buttons as they were.
- **Back and Forward reopen sheets everywhere**: every dialog layer gets its own history entry, so Forward after Back reopens nested sheets in order, also on pages reached in the app and past a page change.
- Settings: the page title no longer shows a focus ring after you switch windows, and a provider's DEFAULT badge sits beside its name.

**Development**

- The test suite is reliable under load: ephemeral ports, CPU-time work budgets, and probes that wait on real conditions. `scripts/reportEval.ts` scores report generation on 10 trap cases, with a scripted subset in CI.

**Upgrading**

- Migrations **050–053 and 055–059** run once on the first boot (054 is reserved for Messages). **Back up first** (`./scripts/backup.sh --force`).
- **Disk and time**: 051 rebuilds the agent audit tables (about twice their size in free disk while it runs, and a slow first boot when the Audit log is large); 053, 057 and 058 rebuild `agent_settings`.
- If a migration refuses because `PRAGMA foreign_key_check` finds broken rows, nothing was changed: fix or clear those rows (or restore the backup) and start again. See [Upgrading to 0.38.0](docs/OPERATIONS.md#upgrades).
- New optional settings: `LOG_LEVEL`, `LOG_FORMAT`, `LOG_SLOW_MS`; the report and fallback models are set in Settings → AI. A ClickHouse or doc server on a private network needs its host in `AGENT_ALLOWED_PRIVATE_HOSTS`.

## v0.37.0 — 2026-10-13

- **Undo survives a restart**: the records behind Undo after removing an attachment are stored in the database, with the same rules as before (60 seconds, ended by any later change to that attachment, and cleared when the event, card, row, file or person is purged).
- **Undo after saving an event**: saving an event that removed files shows one toast with Undo that puts them all back in order, or says how many could be restored.
- **Profile pictures stop showing once removed or replaced**: browsers now check before reusing a picture, so other people stop seeing an old or admin-removed picture on their next page load.
- Migration 049 runs once on the first boot; back up first. No new settings.

## v0.36.0 — 2026-10-13

- **Undo after removing an attachment**: on calendar events, task cards and collection rows the file goes back in the same place and order (and out of the Bin if the removal binned it); in notes the file card or picture goes back into the draft. Undo works for 60 seconds and ends as soon as anyone changes that attachment again.
- **Note uploads show progress**: each file shows its own bar and percentage with Cancel, and leaving a note while files are uploading asks first, including on Back.
- **Admins can remove a member's profile picture** from Team; it is audited, the member is told on the bell, and signing in with Google doesn't bring it back. Other people's changed pictures now update without a reload.
- **Whiteboard "Save as copy"** thumbnails show the saver's own pictures.
- **Form messages**: every form shows the app's own message instead of the browser's "Please fill in this field", announced to screen readers and scrolled into view on phones.
- **Phone and layout fixes**: the Collections row panel and row sheets no longer overflow with long values, and the event editor's error line stays visible.
- No migration and no new settings.

## v0.35.0 — 2026-10-13

- **Attach files almost everywhere**: calendar events, task cards and comments, collection rows, notes (`/file`, `/from files`, paste, drop; non-images become file cards), whiteboards, and chat (pictures go to vision models). Take photo on phones, Choose files, or From Files (with a confirm naming who will see it). Photo locations are removed from JPEG, PNG and WebP before upload.
- **Files › Attachments**: every attachment is an ordinary file in your own private Attachments folder, so it counts toward your storage, shows in Files, and goes to the Bin like anything else. Card and row attachments from earlier versions move there on upgrade, with the same people able to open them.
- **Shared notes show their pictures**: people a note is shared with directly can now open its pictures and files. Publishing a note that would share a file from elsewhere in Files asks you first; an editor can never share your files for you.
- **Profile pictures**: upload, take a photo, or drag one in; crop it square; remove it, or go back to your Google picture. Saved at most 512 px with no location data.
- **S3 storage (optional)**: `STORAGE_BACKEND=s3` keeps file bytes in an S3 or S3-compatible bucket through Bun's built-in client, with `storage-admin migrate`, `verify --hash` and `reclaim`. SQLite stays on disk.
- **Toasts**: notices now use Sonner, typed as success, info, warning or error. Errors stay until closed. **Undo** after moving something to the Bin in every module that uses the Bin, and the Bin's restore label always names where an item really goes.
- **Whiteboard thumbnails show pictures** the board's owner placed.
- **Confirming with Google works**: Google never re-asks for a password, so the old check always failed. A Google round trip for your linked account now confirms API keys, the vault, and password changes. Turning two-factor off, recovery codes, and unlinking Google also need your authenticator or a recovery code; a recovery code now works where the authenticator code did.
- **Keys stay inside their grants**: an MCP or API key can only link files its grants already cover.
- Migrations 046, 047 and 048 run on the first boot; back up first. See [Upgrading to 0.35.0](docs/OPERATIONS.md#upgrades).

## v0.34.0 — 2026-10-08

- **Admin limits for knowledge-base embeddings**: in **Settings → AI → Model providers**, each provider has a **Knowledge bases** section. An admin chooses whether knowledge bases may use the provider, allows any embedding model or only listed ones, and sets the largest size (64 to 3,072 dimensions).
- **Enforced everywhere**: Change embedding model offers only allowed choices and the server refuses others; a new base takes the first allowed model and caps its size; a model that answers larger than the limit stops with an error after one call.
- **Existing bases keep working**: a base already above a newly set limit keeps searching and indexing at its size, is never re-embedded on its own, and says the admin's limit is now lower.
- No migration and no new settings.

## v0.33.0 — 2026-10-08

- **Change a knowledge base's embedding model**: the owner can move a base to another provider, model, or size. Every source is embedded again at the owner's token cost; search is keyword-only until it finishes, and old vectors are deleted at once, so two models are never mixed. It counts as that hour's Re-index, except when the base's provider was removed, where it is the way back to full search.
- **Passage previews**: expand a source on a knowledge base to see each passage's heading and first 300 characters, 20 at a time. Only the owner and managers who can read that source see them.
- **Team → Groups** lists the knowledge bases, agents, and chats shared with a group, with titles only where the admin can open the item.
- **Search limit for keys**: `search_knowledge` through API and MCP keys is limited to 60 a minute and 2,000 a day per key. Re-index all's once-an-hour limit now survives restarts.
- **Group changes take effect at once**: joining or leaving a group re-checks the knowledge sources that depended on it immediately.
- **Chat is off for your role**: when your role can't chat, Chat says so instead of "not available on this server", and shared-chat notifications no longer link to a chat you can't open.
- **Fairer charging and clearer pushes**: in multi-step agent runs, text past the stored reply is no longer charged; push notifications say what kind of notice they are instead of always "Calendar reminder".
- No migration and no new settings.

## v0.32.0 — 2026-10-07

- **Notifications open what they are about**: a removed or lowered share opens that note, folder, file, board, collection, agent, chat, or knowledge base; one Inbox proposal opens that proposal; group, key, sign-in, and Google notices open the right Settings page. Links are built from ids only, and an item you can no longer open shows its list instead. A click in the bell on the first page you opened is no longer undone.
- **Feed links and routines in access pages**: on a member's access page an admin can **Revoke** a calendar feed link and **Pause** a routine (only the owner resumes it); both are recorded in Access activity and tell the member on the bell. **Settings → My access** lists your own feed links and routines with Revoke and Pause/Resume; viewers can revoke their own feed links.
- **Phones**: Tasks and Collections headers take two rows instead of three, with the view switch, filters, and actions in one row that scrolls sideways; the whiteboard load-error buttons are full-size.
- **Settings polish**: each Settings → AI tab has its own browser title and the phone back arrow steps over tabs; Chat policy labels sit right above their controls; no stray focus ring on headings after a click or link; duplicated section headings removed; integration pages no longer say "Google sign-in is linked".
- **Chat**: a Nook key hidden in a tool-server credential (Basic auth, base64, URL-encoded) is refused; "Load image" explains a refused (non-https) link without a request; a reply cut for length is charged only for the text kept; "Chat is off for your role" says why an answer stopped; busy responses carry `Retry-After`; resuming a finished reply ends cleanly; headless Chrome shows as Chrome in Recognised devices.
- No migration and no new settings.

## v0.31.0 — 2026-10-07

- **Formatted agent replies**: headings, bullet and numbered lists (they show again), task lists, tables with a header row that scroll inside the bubble on phones, block quotes, code with Copy, strikethrough, footnotes, and links, in chats, shared chats, public links, and the Audit log. Your own messages stay plain text.
- **Images in replies**: pictures from your Nook files and images embedded in the reply show in the bubble; tap one to view it larger. An outside picture shows as a card with its site and **Load image**: Nook fetches it for you only from a public https address, checks that it is a real image (PNG, JPEG, GIF, or WebP, up to 5 MiB, never SVG), and loading it sends its address to that site. Public chat links never load outside pictures.
- **Pictures from tools**: images an MCP tool returns now show in the tool's details instead of being dropped; each is stored once and counts toward the chat owner's storage.
- **Pick a provider per agent**: the agent editor has a **Provider** choice (Default, or any provider an admin added) and model suggestions from that provider; the agent list shows the provider and the model in use.
- **New sign-in alerts**: an email and a bell notice when your account signs in from a browser it hasn't seen before, with the time, the browser, and how you signed in. **Settings → Security → Recognised devices** lists your browsers and lets you forget them. Nook stores a hashed browser cookie and a browser/OS label, never your IP address. Existing accounts quietly record their first browser after the upgrade.
- **Welcome email** for new accounts, once, about a minute after their first sign-in, using your `APP_NAME`.
- **Fixes**: in a new chat the message box sits at the bottom and the chat header spans the full width; vault rate limits report an exact `Retry-After`, group grants are named in vault Activity, and the daily volume alert shows once.
- Migrations 043 and 044 run on the first boot, so back up first. No new settings. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.30.0 — 2026-10-07

- **Knowledge bases**: in **Settings → Knowledge**, gather published notes, text, Markdown, or CSV files from Files, and pasted text into a base. Nook indexes them in the background and keeps them current when a note is republished. **Try it** shows the best passages with where they came from (for example "Billing › Refunds").
- **Agents that know your material**: tick a base in an agent's **Knowledge** tools and the agent searches it while answering; the chat shows **Searched knowledge** with the passages it used. Search combines meaning and keywords, and falls back to keywords when the provider is unavailable or the budget is spent.
- **Sharing**: share a base at **Can view** (search it) or **Manager** (also add sources, rename, re-index, and attach it to agents). Attaching a base to an agent needs manage. People who can't open a source note see its passages without its title.
- **Always current access**: a note or file that is unshared, moved to the Bin, or deleted stops appearing in search at once, and a blocked owner's bases stop answering. If a base's embedding provider is removed, the base switches to keyword search and says so; Nook never sends its text to another provider.
- **API keys**: Chat → Read can be limited to chosen knowledge bases, giving a key that can only `search_knowledge` over MCP or `/api/v1/tools`.
- **Fixes**: the Add source sheet scrolls with its buttons always in view; dialog footers no longer let rows show beneath them.
- Migration 042 runs on the first boot, so back up first. No new settings. Indexing sends each source's text to your default AI provider's embeddings endpoint, and each search sends the query. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.29.0 — 2026-10-06

- **Share agents and chats**: share an agent or a chat with people, groups, or everyone signed in, at **Can view** or **Manager**, from the Access sheet. People you share a chat with read it live: new messages, renames, and unshares reach their open page at once, and **Continue as a copy** starts their own chat. A shared agent always runs with the runner's own access, never the owner's. Optional **public chat links** (a read-only snapshot anyone with the link can open) stay off until an admin allows them in Settings → AI.
- **Tabbed settings pages**: Settings → AI has **Model providers**, **Tool servers**, and **Chat policy** tabs, and Settings → API keys has **General**, **Vault**, and **Agents** tabs, each with its own address, a count, and New key starting from the tab you are on. Browser Back and Forward move between tabs.
- **Vault**: saving, importing, clearing, or restoring values in a protected environment no longer asks for your password; seeing, copying, or exporting values still does. Saving a new value keeps the value's comment unless you type a new one.
- **Agents**: an emoji picker (search, recently used, remove) when creating or editing an agent. The empty Chat screen has a proper **Create an agent** button, and admins without a model provider get a link to add one.
- **Consistent look**: every New/Add button in Settings is the same size; text boxes, multi-line boxes, and dropdowns share one border, one focus ring, and one font; dialog labels and footer buttons match everywhere.
- **Fixes**: long dialogs (Add provider, Add tool server, New API key, Link Nook key) scroll with their buttons always visible, including on short laptop screens; short dialogs on phones no longer stretch; icons no longer drop above button labels (the vault generator's **Again**, **Sync tools**); Vault settings is wider; idle live updates no longer drop every 12 seconds.
- Migration 041 runs on the first boot, so back up first. No new settings. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.28.0 — 2026-10-06

- **Run agents from scripts and CI**: create an API key in Settings → API keys with **Chat → Run agents** (on all your agents or chosen ones) and call `POST /api/v1/agents/<id>/runs` with `{"input": "…"}` or a short `messages` conversation; add `"stream": true` for server-sent events. `GET /api/v1/agents` lists what the key may run (never the system prompt). MCP clients get `run_agent` and `list_agents`. These runs never create chats.
- **Only safe tools run unattended**: API runs use only tools set to run on their own; anything that would ask first is never offered, and Nook writes stay Inbox proposals.
- **Audit log** (Chat → Audit log): every API and MCP run with its input, steps, tool calls and results, output, tokens and timings, filterable by key, agent, status and date (filters live in the address), exportable as JSON. Admins see metadata only, never content. Kept 30 days by default (`AGENT_AUDIT_RETENTION_DAYS`, 7–365); records cannot be edited.
- **Limits per key**: 2 runs at a time, 20 a minute, 500 a day, plus your own and the instance's run slots and token budgets. A revoked key stops a run within about 2 seconds, even mid-answer; cancelled and stopped runs are charged for what they used.
- **No agent loops**: `run_agent` is refused inside a run, tool servers may not hold Nook keys, keys linked to an agent cannot run agents, and Nook marks outbound tool calls so a server that forwards the mark is refused calling back.
- Migration 040 runs on the first boot, so back up first. New optional setting: `AGENT_AUDIT_RETENTION_DAYS`. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.27.0 — 2026-10-06

- **Tools for agents**: an admin adds MCP tool servers in **Settings → AI → Tool servers** (a Streamable HTTP URL and an optional credential stored encrypted), syncs their tools, and sets each tool's policy: runs on its own, asks first, or off. Anyone allowed picks tools for their agents in **Settings → Agents**.
- **Nook's own tools, through your key**: link one of your own API keys to an agent and pick Nook tools (notes, tasks, collections, calendar…). They run only with that key's permissions, never your full account, and stop at once if the key is revoked, expires, or loses a permission.
- **You stay in charge**: any tool that can change something shows a card in the chat (**Allow once** or **Deny**); unanswered cards expire after 15 minutes. Nook writes become **Inbox proposals** by default, so nothing changes until you approve. Each card is tied to the exact call you saw, and a server or policy that changes while a card waits stops the call.
- **Tool results are treated as untrusted**: fenced and cut to a size cap before the model sees them; the chat shows what was called and what came back.
- **Safe connections to tool servers**: the same rules as model providers (https, private addresses refused unless listed, no redirects, size and time limits, the address pinned), checked when a server is saved and on every call.
- **Local tool programs (stdio)** stay off unless the host sets `AGENT_MCP_STDIO=on` with `AGENT_MCP_STDIO_FILE`; turning them on gives those programs full trust (they can read Nook's keys and data). A separate HTTP bridge container is the recommended way.
- No migration. New optional settings: `AGENT_MCP_STDIO`, `AGENT_MCP_STDIO_FILE`. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.26.0 — 2026-10-06

- **Chat (first slice)**: chat with your own agents through any OpenAI-compatible model provider. An admin adds a provider in **Settings → AI** (base URL, API key, default model; the key is stored encrypted and never shown again, only its last characters) and sets who may chat and daily token budgets. Anyone allowed creates agents in **Settings → Agents** (a system prompt, an optional model, and a step limit) and chats with them in the new **Chat** app: replies stream in as they are written, **Stop** keeps what arrived, **Regenerate** and **Edit** keep every version with a 2 / 3 switcher, chats are searchable, pinnable, renamable, and go to the Bin. Two columns on a computer; list and chat screens with working Back on a phone.
- **Safe rendering**: replies are Markdown (tables, code with Copy, lists) built without HTML strings; images are never loaded, and outside links open through a sheet that shows the full address.
- **The first outbound connection Nook makes**: only to the providers an admin configures, https only (plain http only for hosts listed in `AGENT_ALLOWED_PRIVATE_HOSTS`), private and loopback addresses refused unless listed, no redirects, size and time limits, the address pinned between the check and the connection, and no cookies or Nook headers sent.
- **Private in this release**: agents and chats are their owner's alone; tools, the external API and Audit log, sharing, and knowledge bases follow in the next releases.
- **For developers using MCP**: `list_agents`, `list_chats`, and `get_chat` for keys with the new `agents:read` permission (your own agents and chats only).
- **New settings**: `AGENT_SECRETS_KEY` (or `AGENT_SECRETS_KEY_FILE`; Chat is off without it), `AGENT_ALLOWED_PRIVATE_HOSTS`, `AGENT_MAX_CONCURRENT_RUNS`, `AGENT_RUN_TIMEOUT_S`. `bun server/agent-admin.ts verify-key | rotate-key` checks and rotates the key.
- Migration 039 runs on the first boot, so back up first: it adds the Chat tables and rebuilds the API key grants table once so keys can be granted Chat (and, later, Messages) permissions; every existing key and grant is kept exactly. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.25.0 — 2026-10-05

- **Your own app name**: set `APP_NAME` (for example `APP_NAME=Acme Notes`) and the name appears in every tab title, in link previews when you share a URL, in the installed app's name, in email subjects and the sender name, in the two-factor issuer, and across the app's own screens. Leave it unset to keep "Nook". Internal ids and key prefixes never change.
- **Bin inside Settings**: the Bin is a Settings section now (Workspace → Bin, with its item count). Old `/bin` links still open it. Guests, who can delete nothing, don't see it.
- **A slimmer top bar**: Settings · Inbox · bell · your name · Sign out. The Bin and Team buttons are gone (both live in Settings); admins see the blocked-account count on Settings → Team → Members instead.
- **Fixes**: browser Forward onto a hidden entry after turning a module off no longer leaves the address and the screen out of step (the app's history listener was being re-registered on every render); the Bin is fetched once when opened.
- No migration. `APP_NAME` is the only new setting. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.24.0 — 2026-09-30

- **Vault API keys (`nkv_`)**: a separate kind of API key for scripts, CI, and AI clients that reach only the Vault. Create one in Settings → API keys with **Kind: Vault key**, choosing vaults and environments you can reach yourself, at read or write. A vault key never reaches other modules, and a general key never reaches the Vault, at the API and in the database. Its rights are always your rights at that moment: lose access, and the key loses it too; blocked, and the key stops.
- **Protected environments over keys**: "every environment" never includes a protected one. A key reaches a protected environment only when the grant names it and the key was created with **Allow protected environments** (your password and code at creation stand in for the re-auth window). Protect an environment later and every key that did not name it loses it.
- **REST**: `GET /api/v1/vault/vaults`, secrets, values (`GET`/`PUT` with `expectedVersion`), and version metadata, Bearer only, JSON only, `no-store`. **MCP**: vault keys see only the vault tools (`list_vaults`, `read_vault`, `list_secrets`, `read_secret`, `write_secret_value`, `create_secret`); values go to an MCP client only when the key has **Allow MCP clients to read values** on, and the dialog suggests MCP-only surfaces for such keys.
- **Limits and alerts**: per key, 20 reads a minute and 1,000 an hour, 10 writes a minute and 200 a day, 60 values an hour over MCP, never charged to you. A key that hits a limit, or reads more than 500 values in a day, shows in your bell and in the vault's Activity, once a day.
- **Where keys show**: the vault's Access page lists **Keys with access** (owners see each key; other members see the count and their own), Activity shows `key:<name>` actors with an "API keys" filter, and Team → Keys has a Kind filter that shows vault keys as counts only, never vault names. Members who don't manage access get a read-only Access page.
- **Independent review**: the whole Vault (v0.20.0–v0.24.0) had an independent security review before this release; no HIGH finding, and every MEDIUM was fixed.
- Migration 038 runs on the first boot, so back up first: it only adds (a protected-access flag on keys, a per-environment protected mark on grants, key names on vault events, an index, and triggers that keep vault grants on vault keys). See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.23.0 — 2026-09-30

- **Settings is a full page**: a left nav with an Account group (Security, Notifications, My access, API keys, Modules, About) and a Team group (Members, Invites, Groups, Integrations, Keys, Policies, Templates, Access activity, Email log), each section filling the rest of the screen and scrolling on its own. Team lives inside Settings now; the old `/team/...` links still work and open the same screens. On a phone, Settings opens as a list; a section opens on its own screen with a back arrow, and browser Back returns to the list, then to where you were.
- **Top bar order**: Bin · Team · Settings · Inbox · bell · your name · Sign out, with Sign out as the rightmost action on every screen.
- **Leaving with a new key on screen** asks first everywhere: switching section, the back arrow, Home, Bin, Inbox, the bell, Sign out, and browser Back or Forward.
- No migration and no new settings. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.22.0 — 2026-09-30

- **Shared vaults**: a vault's owner shares it with people and groups per environment at none, read, write, or admin (viewers read at most; guests and integrations never). The Access page is a people × environments grid on a computer and cards on a phone, with a leave guard for unsaved changes. Owners can hand a vault over in one save, and a vault always keeps one owner. Admins who are not members still see nothing: not the name, not the activity.
- **Protected environments**: `prod` is protected by default. Revealing, editing, exporting, or reading the history of a protected environment asks for your password (and code) again, once per 15 minutes per session; a stolen session cookie cannot read it.
- **Import and export**: `.env`, JSON, and CSV, with a preview of what will be created, updated, or skipped; exports are limited to ten an hour, recorded in Activity, and CSV cells that look like formulas are neutralised.
- **Data-key rotation**: whenever anyone loses read on an environment (removed from the vault, from a group, blocked, or demoted to guest), the vault's data key is rotated in the background and the owners get a bell notice to rotate the real credentials upstream, with "Show what they read". Rotate on demand from the vault's settings.
- **Activity and history**: an Activity page per vault (who did what, counts, never values), a version-history dialog with Show and Restore, a tag filter, "Shared with me" on the vault list, and a 64 MiB storage quota per vault creator.
- **For developers using MCP**: still no vault tools; `nkv_` keys, REST, and MCP tools come in the next release.
- Migration 037 runs on the first boot, so back up first: it only adds (a re-auth timestamp on sessions, the vault's stored bytes, two columns on vault events, and a trigger that keeps integrations out of vaults). See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.21.0 — 2026-09-30

- **Connected whiteboards**: pictures from Files on the canvas (insert from your files, upload, or drop; a shared board never shares its pictures, so viewers need the file shared too), links from any shape to a note, card, row, file, or board (or an outside link, opened only after a confirm), a **whiteboard card in a note** (type `/whiteboard`; readers without access to the board see only "Whiteboard unavailable", and the note's Markdown never carries the board's name), **History** with previews and Restore (editing is blocked while a restore runs; nothing drawn meanwhile is lost), **Duplicate**, **Import** of `.excalidraw` files (pictures embedded in the file become Files in the board's folder), SVG export, and whiteboards in the search screen.
- **Never unsavable**: if a picture's file is unshared or deleted, the board takes it off with a message and saves; the half-hourly snapshot is skipped rather than refusing a save when storage is full; a restored version drops pictures you can no longer open.
- **Phones**: tapping a shape's link icon works for outside links too; History, pickers, and confirms close with Back.
- **For developers using MCP**: no new tools; `read_whiteboard` now returns picture references as document ids.
- No migration in this release. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.20.0 — 2026-09-30

- **Vault (first release)**: a new app for your services' secrets, with environments (dev, staging, prod, or your own). Each secret holds one value per environment, with an encrypted comment, twenty kept versions, and the Bin. On a computer it is a secrets × environments grid; on a phone, one environment's cards, picked with the app's own selector and kept in the URL. Values stay masked until you press **Reveal** and hide again after 30 seconds, when the tab is hidden, or when the dialog closes; **Copy** clears the clipboard after 30 seconds unless you copied something else since. The editor masks the value too, with a Show toggle. A generator makes passwords, hex and base64url tokens, and six-word passphrases in the browser. Saving into several environments at once checks every environment's version, so nobody's newer value is overwritten silently.
- **Honest labelling**: **encrypted at rest; anyone with the server and its key can read every secret.** The Vault is for your services' credentials, not a replacement for a personal password manager. Values and comments are encrypted with AES-256-GCM under a per-vault data key wrapped by `VAULT_ENCRYPTION_KEY`; names and tags are plain so you can search them.
- **Off until you set a key**: set `VAULT_ENCRYPTION_KEY` (`openssl rand -base64 32`, different from `TOTP_ENCRYPTION_KEY`) or `VAULT_ENCRYPTION_KEY_FILE` (a file outside the data directory, so backups never contain it). Without it, members see nothing and admins see a "not configured" screen. `bun server/vault-admin.ts verify-key` checks the key; `rotate-kek` re-wraps the data keys under a new key read from a file, refuses while a server is running, and prints fingerprints, never the key. See [docs/OPERATIONS.md](docs/OPERATIONS.md#vault).
- **In this release each vault is its owner's alone**: another member, a viewer, a guest, or an admin who does not own it gets "not found" everywhere. Sharing with people per environment, import and export, `nkv_` API keys, and MCP tools come in the next two releases.
- **Also**: SQLite now runs with `secure_delete` on for every module, so deleted rows are overwritten instead of lingering; the server writes a `server.heartbeat` file in the data directory while it runs.
- **For developers using MCP**: no new tools; no key can reach the Vault yet.
- Migration 031 runs on the first boot, so back up first. It only adds tables; its number is lower than 032–036, which your instance already applied (expected: each migration runs by its own number). See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.19.0 — 2026-09-30

- **Integrations (service accounts)**: admins can set up accounts for AI clients and scripts that act as themselves rather than as a person: a CI job that posts results, a bot that files cards, an agent that reads a shared folder. **Team → Integrations** creates one with a name and a role (member or viewer), and admins create, rotate, narrow, and revoke its API keys there, with their own password. An integration **never signs in**: every sign-in path (password, reset, invite, Google) refuses it, and it gets no email or bell notifications.
- **Reach only what is shared with it by name**: an integration is never part of "everyone signed in" and cannot join a group, so its keys reach only the notes, files, boards, collections, calendars, and whiteboards owners share with it explicitly from the Access sheet, where it appears under **Integrations** with a robot icon and an **Integration** badge. Because admins hold its keys, the sheet says so: *Admins hold its keys and can read what you share with it.* Admins still never read anything that was not shared with the integration.
- **Attribution**: cards, comments, note versions, and whiteboards created through an integration's key show its name with the badge. Team → Keys lists the keys with the integration as owner. `GET /api/v1/me` reports `owner.kind: "service"` for such keys.
- **Blocking and deleting**: block pauses its keys at once; delete revokes them and removes the account when it never had a key and created nothing, otherwise keeps it as **Deleted (kept for attribution)**, which can never be unblocked or re-keyed.
- **Leaving with a new key on screen** now asks first on the integration's page too, including browser Back on phones.
- **For developers using MCP**: no new tools; there are no tools that create or manage integrations or their keys.
- Migration 036 runs on the first boot, so back up first. It only adds (a description and a retired marker on accounts, and database triggers that keep integrations out of sessions and Google sign-in). Nothing about existing people or keys changes. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.18.0 — 2026-09-30

- **Keys limited to chosen items in every module**: an API key can now be limited to chosen folders and notes, folders and files, boards and saved views (only views you own, read only), collections, calendars, routines, and whiteboards. Every tool checks each item it touches: anything outside the key's choice answers "not found" as if it did not exist, and lists, search, Today, and counts include only the chosen items.
- **A REST API for keys**: scripts and CI jobs can call the same tools as MCP over plain HTTPS: `GET /api/v1/me` (what the key can do), `GET /api/v1/tools` (the tools it may call, with their input schemas), and `POST /api/v1/tools/<name>` with a JSON body of the tool's arguments. The tools, arguments, results, limits, and rules are the same as over MCP. Send the key only as `Authorization: Bearer <key>`; a key in a URL is refused. Every error has a stable `code` (`AUTH_REQUIRED`, `KEY_INVALID`, `KEY_POLICY`, `IP_NOT_ALLOWED`, `KEY_IN_URL`, `NOT_FOUND`, `RATE_LIMITED`, and for file uploads `UPLOAD_NOT_FOUND`, `UPLOAD_CONFLICT`, and `UPLOAD_FAILED`; see [docs/USING.md](docs/USING.md#the-rest-api)). For example:

  ```sh
  curl -s -X POST "https://<your nook>/api/v1/tools/list_boards" \
    -H "Authorization: Bearer <YOUR_API_KEY>" -H "Content-Type: application/json" -d '{}'
  ```
- **Where a key is used**: each key says whether it works over MCP (the default), REST, or both. Editing a key can only narrow this, without a password; to widen it, rotate the key or create a new one. Per-minute limits and "last used" are kept for each surface, so a busy script does not slow your AI client down. Admins decide which team roles may use REST and MCP in **Team → Policies** (REST: admins and members by default).
- **Address limits for keys**: a key can be limited to up to ten IPv4 or IPv6 addresses or ranges. This is offered only when the server sits behind a reverse proxy it trusts (`TRUSTED_PROXY_HOPS` of 1 or more). A refused call shows on the owner's key row ("Last refused …") and in its **Recent activity** section, with a shortened address; admins see it in Team → Access activity, without the address.
- **Rotating can change access**: because rotating asks for your password, it can now also change the new key's access, where it is used, and its allowed addresses, including widening them. **Edit** still only narrows, for example from all boards to chosen ones.
- **New optional setting `TRUSTED_PROXY_ADDRESSES`**: the addresses or ranges your reverse proxy connects from. When set, forwarding headers are read only from those proxies. Set it as soon as `TRUSTED_PROXY_HOPS` is 1 or more; otherwise Nook logs a warning at startup and the app port must be reachable only through the proxy (for example `"127.0.0.1:2026:2026"` in `compose.yaml`).
- **Small fixes**: on a computer the Team pages and the Inbox scroll the list and the details separately; the Home header stays in place while Today scrolls; member pages no longer log a console error while Google sign-in is off; Back after deleting a note or file from its list no longer takes an extra step; the **Publish version** button is larger on phones; End, Home, PageDown, and PageUp scroll the Files list and long notes; an open Access sheet stops offering guests once sharing with guests is turned off; and Access activity lines read as sentences.
- **For developers using MCP**: there are no new tools, and no tool on either surface deletes forever, shares, or manages keys. Invalid arguments now name the argument on every tool (`"cardId: Invalid UUID"`), the `Bearer` scheme is accepted in any letter case, and every key that does not authenticate (mistyped, expired, rotated, or revoked) answers the one code `KEY_INVALID`; the reason is shown only to the key's owner.
- **Not in this release**: service accounts.
- Migration 033 runs on the first boot, so back up first. Existing keys are unchanged: they stay MCP-only with no address limit, and REST is off on new keys until chosen. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.17.0 — 2026-09-30

- **Whiteboards**: a new app for sketches, diagrams, and floor plans, built on the Excalidraw editor: shapes, arrows, lines, freehand drawing, text, colours, undo and redo, and Mermaid diagrams turned into shapes. The editor ships inside Nook and runs entirely from your own server: it makes no requests to other sites, its fonts are included, and the content security policy is unchanged. A browser downloads it only when someone opens a board.
- **Boards live in Files**: each board is a `.excalidraw` file in one of your folders and appears in the Files list with its own icon. You can rename it, move it to another folder, download the `.excalidraw` file, export a PNG, or delete it to the Bin and restore it from there. Boards count toward your storage.
- **Saving**: changes save by themselves, at the latest every 5 seconds while you keep drawing. When the connection drops, a copy of your unsaved work is kept on the device and sent when the connection returns, even if you do not reopen the board. Leaving the page right after drawing keeps the change.
- **Two devices**: if a board changed on another device, Nook asks whether to **Reload latest** or **Save mine as a copy**; nothing is overwritten silently.
- **Safety net**: when a save empties a board, or leaves a board of 10 or more shapes with fewer than half of them, the version before is kept (the newest five per board), and the owner can bring it back with **Restore previous version**.
- **Sharing**: share a board with people and groups through the Access sheet. Only the owner edits; everyone else gets a view-only canvas with a banner naming the owner.
- **Search**: board names and the text on boards are indexed. For now you can search them through the web API and the MCP tool `list_whiteboards`; the Search screen in the app does not show whiteboards yet.
- **Around the app**: Settings → Modules has a Whiteboards row (on by default), Today lists recent whiteboards, and on phones pinching zooms the canvas, not the page.
- **API keys and MCP**: two new key permissions, **Read whiteboards** and **Create whiteboards**, and a key can be limited to chosen boards. New MCP tools `list_whiteboards`, `read_whiteboard`, and `create_whiteboard`; no tool edits, deletes, or shares a board. Existing keys gain nothing.
- **Not in this release**: images on the canvas, links from shapes to Nook items, embedding a board in a note, a full version history, importing `.excalidraw` files as boards, SVG export, and a whiteboards filter in the Search screen.
- Migration 030 runs on the first boot, so back up first. The Docker image grows by about 26 MB. No new settings; if you ever changed the key modules in **Team → Policies**, tick Whiteboards there before keys can use it. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.16.0 — 2026-09-30

- **Long pages scroll again (fix)**: Team pages (members, Policies, Keys, Access activity, Groups, Templates, Invites, a member's Access page, the email log), the Bin, Inbox, Routines, Notifications, the Calendar month on a computer, the Files list and grid on phones, and the sign-in pages on a phone held sideways could not be scrolled with the mouse wheel, touch, or the keyboard, so controls below the first screen (for example **Save policies**) could only be reached with the Tab key. They all scroll now.
- **Faster loading**: the app's files are now cached by the browser and sent compressed. Files whose names change with each release are kept for a year; the app page, the service worker, and the manifest are checked on every load, so a new release is picked up at once. In our measurement, loading Home the first time dropped from about 1.9 MB to about 0.42 MB, and a reload from about 1.9 MB to under 1 KB. Nothing to configure.
- **No more browser pop-ups**: every confirmation (an API key you have not saved yet, discarding a draft, **Delete forever** and **Empty Bin**, leaving Files during an upload, turning off two-factor, new recovery codes) uses Nook's own dialog, which fits on phones and closes with the Back button. Leaving Files with the browser's Back button during an upload now asks first.
- **API keys**: creating or rotating a key offers **No expiry**, unless the team policy requires an expiry, in which case the choice is disabled and says why. While that policy is on, a key without an expiry is blocked (not revoked), and its row says "Rotate it to give it one." The API keys page is now **Settings → API keys** at `/settings/keys`; old `/settings/mcp` links still open it.
- **Notes**: **Move to folder…** moves the open note, on a computer (toolbar) and on a phone (the ⋯ menu).
- **Today**: Today asks once whether you want the morning email digest (**Every morning**, **Mondays only**, or **No thanks**). It appears only when email is on, your address is verified, your account is at least a week old, the digest is off, and you have not answered before.
- **Calendar and Files**: a muted calendar says **Muted** in words, not only with an icon; the Calendar header has a **Bin** button like the other apps; the Files list/grid toggle is larger on phones.
- **Access**: after sharing with a guest is refused, the Access sheet marks the guest rows that were kept right away; notices and invites word deleted groups and invite templates more clearly; the key filter in **Team → Access activity** shows the owner of keys that are no longer live.
- **Smaller fixes**: Back no longer repeats a step after you delete the note or file you were viewing; lists of boards, collections, and calendars need fewer database queries; a request for a missing file with an extension (such as `/favicon.ico`) now answers 404 instead of the app page; `/robots.txt` asks search engines not to index Nook; and if the app fails to load, a short message suggests reloading instead of an empty page.
- Migration 035 runs on the first boot, so back up first. No new settings and no new MCP tools; see [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.15.0 — 2026-09-29

- **Sign in with Google**: the sign-in, register, and invite pages offer **Continue with Google**. A Google address with no account gets one automatically when registration would allow it: open registration, a valid invite, or the first account on an empty instance (which becomes the admin). Accounts with two-factor on still enter their Nook code after Google. `ALLOWED_EMAILS` and blocking apply as for passwords.
- **Sign-in methods**: `AUTH_METHODS` is `password` (the default), `google`, or `both`, enforced on the server. `password` turns Google sign-in off; `google` turns off password sign-in, registration with a password, forgot and reset password, and password change. Upgrading changes nothing until you set it.
- **New settings**: `AUTH_METHODS` (default `password`), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (empty; both required for `google` or `both`, or the server refuses to start), `GOOGLE_ALLOWED_DOMAINS` (empty; optional list of email domains allowed to use Google sign-in; it does not restrict password registration), and `TRUSTED_PROXY_HOPS` (0 to 5, default `0`; the number of reverse proxies in front of Nook).
- **Profile pictures**: a Google user's picture replaces the letter in the header, Settings, Team, the Access sheet, card assignees and the assignee picker, and comment authors. The server downloads it at sign-in and serves it from your Nook, so browsers never contact Google and the content security policy is unchanged. Without a picture, or if it fails to load, the letter is shown. Pictures are stored in the data directory (`avatars/`) and included in backups.
- **Linking existing accounts**: a Google sign-in links automatically only to an account whose address Nook has verified, and only when Google is authoritative for that address (a Gmail address, or a Google Workspace account on the address's own domain). Otherwise nothing about the account changes and the person is told what to do. Password users link in **Settings → Security → Link Google** after confirming their password. An admin can allow a link from **Team** (once, within 24 hours), optionally resetting the account first, and can allow re-linking when someone recreated their Google account. The host command line does the same: `allow-google-link <email> [--reset | --keep-credentials]` and `unlink-google <email>`.
- **New admin powers**: **Allow Google sign-in**; **Reset account for Google sign-in** (signs the account out everywhere, revokes its API keys and calendar feed links, removes its password and two-factor, makes everything it owns private and removes its shares, revokes its open invites, and pauses its routines; content is kept), offered in the app only for accounts whose address was never verified and never for admins or accounts that were admins in the last 24 hours; **Allow re-linking** (when the new Google account signs in, the previous holder's sessions, API keys, calendar feed links, and unused password-reset links end, and by default the password and two-factor too); and **Unlink** (the member is signed out everywhere). Each asks for your own password (or a Google confirmation) and two-factor code, is recorded in **Team → Access activity**, and tells the member on the bell and, with email on, by security mail; a reset is also shown at their next sign-in.
- **Accounts without a password**: people who sign in only with Google are asked to **Confirm with Google** where others give their password (new API key, rotate, two-factor setup); it needs a fresh Google sign-in.
- **Rate limits**: password sign-in, account creation, and invite preview are now also limited per client address (20, 5, and 10 a minute), in addition to the per-email and instance-wide limits. Behind a reverse proxy set `TRUSTED_PROXY_HOPS` so each visitor counts alone.
- **Fixes**: after turning on two-factor, Settings now stays open on the recovery codes (**Copy all**, **Download**, **I saved them**); before, they disappeared at once. No new MCP tools for sign-in or Google accounts, and API keys are unaffected.
- Migration 034 runs on the first boot, so back up first. Nothing changes for sign-in until you set `AUTH_METHODS`; see [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades) for the Google Cloud setup and reverse-proxy advice.

## v0.14.0 — 2026-09-29

- **Member access**: admins open **Team → a member → Access** to see everything that person can reach, per kind, one row per item with each way they reach it (shared directly or through a group), plus how many items are shared with everyone signed in, their groups, and their API keys. Items the admin cannot open are shown without their title, as "Board owned by" and the owner's name.
- **Reduce only**: from that page admins can lower a level, remove a direct share, or take the person out of a group. Each change asks for confirmation, is recorded, and tells the item's owner or the person on the bell. Nothing on the page grants or raises access.
- **Reset access**: removes a person's direct shares and group memberships, revokes their API keys and calendar feeds, and pauses their routines, with counts shown before and after. Items the person owns are untouched. It is not offered on your own account.
- **My access**: **Settings → My access** (`/settings/access`) shows, read-only, what you can reach and through what. Guests do not have it.
- **Access templates**: **Team → Templates** holds a role and groups. Pick one on an invite and the new account joins those groups when it registers. An invite keeps the template as it was when the invite was made, so later edits do not change invites already sent; deleting a template leaves its invites working with their role and no groups. Applying a template to an existing member adds its groups and never changes their role. With sharing with guests off, a guest skips groups that have items shared with them.
- **Access activity**: **Team → Access activity** shows who changed whose access, filtered by person, group, key, and kind of change.
- **Bell**: the bell now tells you when you are added to or removed from a group, when an admin lowers, removes, or resets access (to your items, or yours), and when an admin revokes your API key. The Access sheet tells an owner how many of their API keys can reach the item.
- **Fixes**: the New group dialog focuses the name and checks it inline; wording fixes. No new MCP tools, and API keys cannot manage access.
- Migration 032 runs on the first boot, so back up first. Admins gain new powers to see and reduce access; see [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.13.0 — 2026-09-29

- **Passwords**: change your password in **Settings → Security** with your current password, plus a two-factor code when you use one; your other devices are signed out. With email on, **Forgot password?** on the sign-in page mails a single-use link that works for 30 minutes, and a security email says when a password was changed or reset. With email off there is no self-service reset and the links are hidden. Settings also says when two-factor cannot be set up because this Nook has no TOTP key.
- **Groups**: admins create groups in **Team → Groups** (`/team/groups`) and decide who is in them; owners share items with a group, and its members follow as people join or leave.
- **Levels**: each person or group gets a level: **Can view**, **Can comment** (boards), **Can edit**, or **Manager** (boards, collections, and calendars). People who can edit a note write its draft and publish it. Files and task views stay view-only for other people.
- **One Access sheet**: the **Share** button on notes, folders, files, boards, task views, collections, and calendars opens the same Access sheet. It warns before a change of audience drops people, and asks before discarding unsaved changes.
- **Sharing with guests**: **Team → Policies** has a switch for sharing with guests. While it is off, new shares that would reach a guest are refused, whether directly, through a group, by adding a guest to a group that already has shares, or by changing such a member to the guest role. What is already shared stays until its owner changes it, and can be lowered or removed but not raised.
- **Fixes**: viewers, commenters, and guests no longer see card actions they cannot use. On a page loaded directly, Back closes an open dialog at every width; dropdowns and pickers are their own Back step; Board settings and the Calendars sheet stay open under the dialogs they open. New Notes folders and links use the app's own name dialog instead of browser prompts. A routine's "due" state now follows the same clock as its next run time.
- **API keys**: structure tools on boards (rename and recolour tags, WIP limits, create and start sprints) work through a key only for the board's owner; a manager's key is refused. Creating a board tag now needs the edit level. No new MCP tools.
- Migration 029 runs on the first boot, so back up first. Some owner powers move to managers; see [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.12.0 — 2026-09-28

- **API keys**: Settings → API keys replaces Settings → MCP. Build a key one permission at a time (module, permission, and all or chosen boards, collections, or calendars) with an expiry within your team's policy. The token is shown once. Edits only narrow a key (rename, remove permissions, lower Write to Read, choose fewer items, bring the expiry closer); **Rotate** issues a new secret and lets the old one stop now or keep working for 1 hour, 24 hours, or 7 days. Each key shows its 14-day usage. A key limited to chosen items sees nothing outside them, including through relations, event links, and collection note fields. Existing MCP keys keep exactly the reach they had.
- **Team keys and policies**: **Team → Keys** (`/team/keys`) lists every live key for admins, never its secret, with **Revoke** and a reason the owner sees. **Team → Policies** (`/team/policies`) sets the longest and default key lifetime, keys per person, and which surfaces and modules each role's keys may use, with a preview of how many keys a change would block.
- **Email digests, reminders, and mutes**: a daily or weekly digest at your local time; calendar reminders by notification, email, or both; an email when an event you set a reminder on is changed or cancelled; optional sprint started and completed and Bin clean-up emails (off by default); and **Mute emails** per board or calendar, listed under **Muted** in Settings → Notifications → Email.
- **Bounces and complaints**: an optional Resend webhook (`RESEND_WEBHOOK_SECRET`) stops mail to addresses that bounce or report spam, with **Try again** once a day in Settings, and **Team → Email log** tags recipients whose mail is held back.
- **Fixes**: focus returns to the opener when Calendar and API keys dialogs close, phone Forward reopens a sheet that Back closed with no dead history step, deleting a note confirms in the app's own dialog, the header Bin badge refreshes after a restore or delete, reminder rows say how each reminder is sent, and mail subjects stay within their length cap after defanging.
- Migrations 025 and 028 run on the first boot, so back up first. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.11.0 — 2026-09-28

- **MCP write coverage**: three new opt-in scopes. `notes:publish` lets an agent publish a note draft it has read, `files:write` lets it upload files, store text files, create folders, and rename or move files, and `bin:write` lets it move items to the Bin and restore them (never forever). Existing keys gain nothing. Settings → MCP has a **Review** dialog per key listing what it binned, with **Restore all** for that key.
- **Routines and runs**: scheduled routines, at `/inbox/routines`, that your MCP agents run on a cadence. Each run is listed in its history with the proposals it made; pause and resume a routine at any time. Routine proposals reach the Inbox and, when email is on, your email.
- **Outbound email**: Resend via `RESEND_API_KEY` and `MAIL_FROM`, off unless both are set. Verified addresses, per-user email settings in Settings → Notifications → Email, one-click unsubscribe pages, and **Team → Email log** for admins. Templates cover invites, security notices, assignments, comments, shares, and proposals. Links in mail point only to `APP_ORIGIN`.
- **Fixes**: steadier ordering for rows created in the same millisecond, React 19 handler bugs, History and Back layering for dialogs and sheets, the phone Settings tab strip scrolls to the active section, 44 px phone targets, new cards go into the active sprint when none is given, note-draft proposals are compared with the draft the agent built on, a resumed routine does not re-run a slot that already ran, MCP `create_sprint` dates sprints by default, and an open note refreshes when its draft is published from the Inbox.
- Migration 026 runs on the first boot, so back up first. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.10.0 — 2026-09-28

- **Team invites**: admins create single-use invite links at `/team/invites`, optionally bound to one email address, with a fixed role. When email is configured, Nook sends the invite by email.
- **Outbound email** through Resend, off unless `RESEND_API_KEY` and `MAIL_FROM` are both set.
- **Emoji reactions** on card comments.
- **Agent inbox**: MCP keys with `inbox:read`/`inbox:write` propose changes instead of making them; you approve or reject each one in the app only, with a diff. Bulk approve, **Proposals awaiting you** on Today, an Inbox button with a badge, and opt-in push.
- **Review fixes**: rejecting a draft proposal restores your own draft; proposals from a revoked key are superseded; expiry is enforced on approve.
- **QA fixes**: the Settings → MCP checkbox no longer crashes, an app-wide error card replaces a blank page, phones show the page name, a chip marks stale proposals, and bulk approve names the proposals that failed.
- Migrations 018, 021, 022, and 027 run on the first boot, so back up first. See [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

## v0.9.3 — 2026-09-27

- **The task card opens as a drawer on desktop**: a full-height panel on the right, with the fields column on the left, the description and comments on the right, and the comment box pinned at the bottom. Phones are unchanged.
- **The card composer stays a centred dialog**, so creating a card works as before. No migration in this release.

## v0.9.2 — 2026-09-27

- **Today** is grouped into **Today**, **Recent work**, and **Housekeeping**, and empty sections fold away.
- **Tags** get distinct colours, and creating one is easy to find: the list opens on focus, with a **Create** row and **+ New tag**.
- **Due** is a picker with **Apply** and **Cancel** and quick picks; lane cards are tidier, and the card dialog is wider, with two columns on large screens.
- **Subtasks always belong to a task**: the parent field offers **Choose a task…**, and **Make it a task** turns a subtask into a task.
- **Sprint defaults per board** (duration, start rule, name pattern), **New sprint** from the header switcher, a dedicated **Sprints** page, and a prompt when no sprint is active.
- **Team** role changes and blocking no longer ask for your password; the session, CSRF check, and audit log still apply. Long dropdown lists scroll again. No migration in this release.

## v0.9.1 — 2026-09-27

- **Card descriptions size to their text** in the card dialog and the full-page card, growing as you type and scrolling past 60% of the screen.
- **Calendar month**: click an empty part of a day (or its **+**) to add an event on it; on a phone, tap the day, then **New event on <date>**.
- **Copy link** on cards (the card header and a board card's ⋯ **More actions**), without the view or filters, plus even spacing on the Tasks home. No migration in this release.

## v0.9.0 — 2026-09-27

- **Viewer and guest roles** with read-only enforcement on the server; `SIGNUP_ROLE` (default `guest`) sets the role of new accounts.
- **Task hierarchy and sprints**: subtasks, epics and stories, hierarchy templates, sprint planning, and a lighter board payload.
- **Tasks home** with My work and saved cross-board views. Migration 019 runs on the first boot, so back up first.
- **Review and QA fixes**: read-only roles can edit only their private views (with a Make private option for shared ones), Columns view says how many epics it hides with a Show all levels switch, focus moves into sheets and dialogs, and 44 px phone targets.

Earlier releases: [release notes](https://pankajsoni19.github.io/nook/#whats-new).
