# Outpost

A local app for finding, reading and questioning research papers with the help of bots.

## Reading

**Passage**:
One block of a paper as the reader shows it, such as a paragraph, equation, table or figure.
_Avoid_: Block, chunk

**Note**:
The user's own words attached to a quote from a passage. Only the user writes notes.
_Avoid_: Comment, annotation

**Highlight**:
A note with no words of its own, only the quote.

**Mention**:
Words in a passage that point to something else in the same paper, such as the "12" in "[12]". A mention of a reference is a citation.
_Avoid_: Link, cross-reference

**Target**:
Where a mention leads: a passage, with any that belong to it such as a table's rows, or one entry in the reference list. A mention without one is plain text.

**Lookup**:
Something already in the paper, shown without leaving the passage being read: such as a reference, an equation, a figure, the start of a section or a definition.
_Avoid_: Preview, tooltip

**Definition**:
The authors' own sentence saying what a term or symbol means. Wording written by Claude is never a definition.
_Avoid_: Meaning, gloss

**Explanation**:
New text written by Claude to help the user understand a passage. It is temporary unless the user saves it, and is never part of the paper or a note, even when saved.
_Avoid_: Summary, simplification, AI note

**Explainer**:
The built-in writer of explanations. It is not a bot: it has no chat, personality or history.
_Avoid_: Reader bot, assistant
