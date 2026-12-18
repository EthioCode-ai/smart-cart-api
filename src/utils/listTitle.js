// src/utils/listTitle.js
// ============================================================
// Server-side backstop for list titles.
//
// The client bug that wrote a truncated prompt into the title bar is fixed in
// app 2.0.10 (utils/listName.js), but build 22 is installed and will keep
// creating lists called "Give me a recipe for spaghetti Bolo...". A client fix
// only protects clients that have it, so the title is cleaned here too.
//
// Deliberately narrower than the client's version: the server has no prompt to
// recover a subject from, only the title it was handed. So it removes the
// symptom - the mid-word truncation and the command preamble - and leaves
// anything already reasonable untouched.
// ============================================================

const MAX = 60;

const PREAMBLE = /^\s*(?:can you (?:please )?)?(?:give me|show me|tell me|help me|find me|make me|build me|create|generate|add all the|add|plan|suggest|recommend|i need|i want|what do i need|how do i|how to)\b[\s:,-]*/i;
const CONNECTIVE = /^\s*(?:a|an|the|some|my|our|list for making|list for|recipe for|ideas for|stuff for|things for|items for|to make|to prepare)\b[\s:,-]*/i;

/**
 * Clean a list title. Returns a trimmed, non-empty string.
 * @param {string} raw the title as the client sent it
 */
function cleanListTitle(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return 'Shopping List';

  // A trailing ellipsis is the tell-tale of the old client's substring(0, 40).
  const wasTruncated = /\.{3}$|…$/.test(s);
  s = s.replace(/(?:\.{3}|…)+$/, '').trim();

  if (wasTruncated || s.length > MAX) {
    // Only then is it worth unwrapping a command, since a deliberate title
    // like "Add-ons for Sunday" should survive untouched.
    let prev = null;
    while (prev !== s) {
      prev = s;
      s = s.replace(PREAMBLE, '').trim();
      s = s.replace(CONNECTIVE, '').trim();
    }
  }

  if (s.length > MAX) {
    const cut = s.slice(0, MAX);
    const lastSpace = cut.lastIndexOf(' ');
    // Cut on a word boundary and do not re-add an ellipsis: the fragment look
    // is the thing being fixed.
    s = (lastSpace > 16 ? cut.slice(0, lastSpace) : cut).trim();
  }

  s = s.replace(/[\s,;:.-]+$/, '').trim();
  if (!s) return 'Shopping List';
  // Capitalise a leading lower-case word left behind by stripping a preamble.
  return s.charAt(0).toUpperCase() + s.slice(1);
}

module.exports = { cleanListTitle };
