ALTER TABLE `Message` ADD COLUMN `statusKind` VARCHAR(16) NULL;
UPDATE `Message` SET `statusKind` = 'group'
WHERE JSON_TYPE(JSON_EXTRACT(`message`, '$.groupStatusMessageV2')) = 'OBJECT'
   OR JSON_TYPE(JSON_EXTRACT(`message`, '$.groupStatusMessage')) = 'OBJECT';
UPDATE `Message` SET `statusKind` = 'personal'
WHERE `statusKind` IS NULL AND (`remoteJid` = 'status@broadcast' OR JSON_UNQUOTE(JSON_EXTRACT(`key`, '$.remoteJid')) = 'status@broadcast');
