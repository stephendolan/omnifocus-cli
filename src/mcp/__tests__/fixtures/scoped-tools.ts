/** The tools a caller limited to folders is offered, by what its scope allows. */
export const SCOPED_READ_TOOLS = [
  'get_folder',
  'get_project',
  'get_project_stats',
  'get_tag',
  'get_tag_stats',
  'get_task',
  'get_task_stats',
  'list_folders',
  'list_projects',
  'list_tags',
  'list_tasks',
  'search_tasks',
  'search_tools',
];
export const SCOPED_WRITE_TOOLS = [
  'complete_project',
  'create_folder',
  'create_project',
  'create_task',
  'delete_folder',
  'delete_project',
  'delete_task',
  'update_project',
  'update_task',
];
/** The tools only a caller with the whole database is offered. */
export const FULL_ONLY_TOOLS = [
  'create_tag',
  'delete_tag',
  'get_inbox_count',
  'get_perspective_rules',
  'get_perspective_tasks',
  'list_inbox',
  'list_perspectives',
  'update_perspective_rules',
  'update_tag',
];
