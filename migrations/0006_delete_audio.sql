-- Deleting the cloud audio once it is transcribed (docs/design/delete-cloud-audio.md).

-- 1: the cloud copy of a meeting's audio is deleted as soon as its transcript is saved.
ALTER TABLE users ADD COLUMN delete_audio INTEGER NOT NULL DEFAULT 0;
