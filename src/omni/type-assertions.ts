// Type-level checks, never bundled or run. Each @ts-expect-error fails the
// type check if the line below it stops being an error, which is how a
// regenerated omniautomation.d.ts that lost its element types, a property
// OmniFocus does not provide, or a database collection declared outside
// universe.ts gets noticed.

export function collectionElementsAreTyped(
  database: Database,
  project: Project,
  tag: Tag,
  folder: Folder
) {
  // @ts-expect-error elements of flattenedTasks are Task
  void database.flattenedTasks[0].noSuchProperty;
  // @ts-expect-error elements of Project.tasks are Task
  void project.tasks[0].noSuchProperty;
  // @ts-expect-error elements of Tag.children are Tag
  void tag.children[0].noSuchProperty;
  // @ts-expect-error elements of Folder.projects are Project
  void folder.projects[0].noSuchProperty;
  for (const task of database.inbox) {
    // @ts-expect-error iterating the inbox yields Task
    void task.noSuchProperty;
  }
}

export function projectsHaveNoEffectiveActive(project: Project) {
  // @ts-expect-error Project is not an ActiveObject; see projectIsRemaining
  return project.effectiveActive;
}

export function unknownDatabaseGlobalsAreErrors(database: Database) {
  // @ts-expect-error OmniFocus moves projects with moveSections
  moveProjects([], database.library.ending);
}

// Only universe.ts can name a collection; everything else is handed a Universe.
// `document` is left out: the root project's DOM types declare one, and
// runtime.test.ts checks where the runtime's is declared.
export function collectionsAreNotGlobal() {
  // @ts-expect-error declared in universe.ts alone
  void flattenedTasks;
  // @ts-expect-error declared in universe.ts alone
  void flattenedProjects;
  // @ts-expect-error declared in universe.ts alone
  void flattenedFolders;
  // @ts-expect-error declared in universe.ts alone
  void flattenedTags;
  // @ts-expect-error declared in universe.ts alone
  void folders;
  // @ts-expect-error declared in universe.ts alone
  void tags;
  // @ts-expect-error declared in universe.ts alone
  void inbox;
  // @ts-expect-error declared in universe.ts alone
  void library;
}
