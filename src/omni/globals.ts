// Omni Automation exposes the default Database's members as globals inside
// evaluateJavascript. These are the ones that act on objects a caller already
// holds. Each takes its type from the generated Database class, so a name
// OmniFocus does not provide fails the type check.
//
// The collections that lead to objects (flattenedTasks, inbox, library, and
// the rest) are declared in universe.ts alone, so that everything else reaches
// the database through a Universe.
//
// This is a .ts file rather than a .d.ts so that skipLibCheck does not hide an
// unknown member.
declare global {
  const moveTasks: Database['moveTasks'];
  const moveSections: Database['moveSections'];
  const moveTags: Database['moveTags'];
  const deleteObject: Database['deleteObject'];
}

export {};
