import { hasMigration, markMigration } from "../schema-utils.js";

export function ensureUserAssetLibraryMigration() {
  const migrationKey = "user_asset_library_v1";
  if (hasMigration(migrationKey)) return;
  // The tables are created additively above. This is only an operator-visible
  // checkpoint; it does not rewrite existing rows or files.
  markMigration(migrationKey);
}

export function ensureUserAssetFoldersMigration() {
  const migrationKey = "user_asset_folders_v1";
  if (hasMigration(migrationKey)) return;
  // Folder ownership is additive. Existing assets retain NULL folder_id and
  // therefore remain in the virtual root folder.
  markMigration(migrationKey);
}

export function ensureGenericAutomationTaskMigration() {
  const migrationKey = "automation_generic_tasks_v1";
  if (hasMigration(migrationKey)) return;
  markMigration(migrationKey);
}
