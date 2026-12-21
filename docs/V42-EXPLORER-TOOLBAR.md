# V42 toolbar follow-up

The Chat toolbar shows Explorer, History, chat-history search, New chat, and Settings in this order. Toolbar actions use bare icons with keyboard focus rings and consistent hit areas. The centered search field submits on Enter (Search on touch keyboards) to the existing IndexedDB-backed history dialog. It starts a fresh keyword search without modifying stored chats. The current room title remains editable directly above the transcript, and libraries retain their existing search boxes.

The Explorer stays open when an item within it is selected. It closes via its toolbar toggle, the edge rail, Escape, or a click outside. On compact layouts the outside-click layer is fully transparent: it avoids activating content behind the drawer but does not dim or blur it. Desktop remains a split view. Modal backdrops outside Explorer are unchanged.
