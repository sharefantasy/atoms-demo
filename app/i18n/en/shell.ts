// Shell-area UI copy (English): home page, header, preview area, overlays and API errors.
// Verbatim from ui-design §9 and limits-and-demo-data §3, §6; entries marked * have no English
// counterpart in the docs and are written to match the same sentence pattern.
export default {
  // Home
  'home.title': 'Hand it off in one sentence. Every step accounted for.',
  'home.subtitle': 'You describe the job. The agent handles it. What you see is what you get — refine it until you love it.',
  'home.placeholder': 'Describe the app you want…',
  'home.send': 'Send',
  'home.optPlanDesc': 'Get a plan first; nothing builds until you approve it',
  'home.optRaceDesc': 'Two lanes run side by side; you pick one. With Plan checked, the lanes are two plans',
  'home.optNoneHint': 'Leave both unchecked to build directly',
  'home.comboPlan': 'A plan first; build after you approve',
  'home.comboRace': 'Race two builds right away, pick the better one',
  'home.comboPlanRace': 'Plan race: two plans side by side, then choose how to build',
  'home.modeLabelBuild': 'Build',
  'home.modeLabelPlan': 'Plan',
  'home.modeLabelRace': 'Race',
  'home.modeLabelPlanRace': 'Plan race',
  'home.tryExamples': 'Try an example',
  'home.recent': 'Recent projects',
  'home.recentCollapse': 'Collapse',
  'home.recentExpand': 'Expand',
  'home.archivedSection': 'Archived',
  'home.archive': 'Archive',
  'home.unarchive': 'Unarchive',
  'home.delete': 'Delete',
  'home.deleteTitle': 'Delete this project?',
  'home.deleteBody': 'Its conversation, versions and drafts are removed for good. This cannot be undone.',
  'home.deleteConfirm': 'Delete',
  'home.cancel': 'Cancel',
  'home.manageError': "Couldn't do that.",
  'home.recentEmpty': 'No projects yet. Start above.',
  'home.recentError': "Couldn't load recent projects.",
  'home.retry': 'Retry',
  'home.charLimit': 'Character limit reached.',

  // Header and marks
  'shell.home': 'Home',
  'shell.versions': 'Versions',
  'shell.preset': 'Built-in example',
  'shell.demo': 'Demo',
  'shell.demoData': 'demo data',
  'shell.previewTitle': 'Generated app preview', // *

  // Model status and demo banner (limits-and-demo-data §6)
  'shell.modelReady': 'Model: ready',
  'shell.modelChecking': 'Model: checking',
  'shell.modelDemo': 'Model: unavailable · Demo mode',
  'shell.banner.noKey': 'Demo mode: no model key is configured on the server.',
  'shell.banner.keyInvalid': 'Demo mode: the model key is invalid.',
  'shell.banner.quota': 'Demo mode: the model quota is used up.',
  'shell.banner.upstream': 'Demo mode: the model service is unavailable right now.',
  'shell.banner.tail': 'New generations use built-in examples through the same pipeline, labelled "Demo".',
  'shell.demoContentNote': 'This project contains content generated from built-in demo data, labelled "Demo".', // *

  // Connection and run status
  'shell.connectionLost': 'Connection lost. Reconnecting…',
  'shell.reconnecting': 'Reconnecting', // *
  'shell.waitQuestion': 'Waiting for your answer',
  'shell.waitApproval': 'Waiting for your plan approval', // *
  'shell.waitQuestionFirst': 'Answer the question above first',
  'shell.waitApprovalFirst': 'Approve or decline the plan first',
  'shell.verifyWait': 'Behaviour checks run in this open page; keep it open until they finish',
  'shell.raceRacing': 'Race in progress',
  'shell.raceChoosing': 'Race finished · Pick one',
  'shell.raceNonePassed': 'Race finished · Neither lane passed', // *

  // Waiting notes above the composer (limits-and-demo-data §3)
  'shell.retry': 'Retrying (attempt {n} of {max}, {s} s to go)', // *
  'shell.modelWait': 'Waiting for the model ({s} s elapsed, limit {max} s)', // *
  'shell.queueWait': 'Queued ({n} ahead)', // *

  // Preview area
  'shell.previewEmpty': 'Your app appears here once a version is ready.',
  'shell.previewLoading': 'Loading Version {n}', // *
  'shell.reload': 'Reload',
  'shell.draftPreview': 'Draft preview · failed checks, not a version',
  'shell.backToCurrent': 'Back to current version',
  'shell.viewingVersion': 'Viewing Version {n}',
  'shell.backToLatest': 'Back to latest',
  'shell.current': 'Current',
  'shell.restoredFrom': 'Restored from version {n}',
  'shell.restore': 'Restore to this version',
  'shell.restoreTitle': 'Restore this version?',
  'shell.restoreBody': 'Version {n} will be copied as the new current version. History is kept.',
  'shell.restoreBusy': 'A run is in progress. Restore after it finishes.',
  'shell.export': 'Export',
  'shell.exportTitle': 'Export this version?',
  'shell.exportBodyReact': 'This version and the current data will be packed for download: the React project becomes a zip that runs with npm install. The data is a snapshot of right now.',
  'shell.exportBodyHtml': 'This version and the current data will be packed for download: the single-file app becomes an offline HTML file. The data is a snapshot of right now.',
  'shell.error.restoreBusy': 'A run is in progress. Restore after it finishes.',

  // Overlays
  'overlay.cancel': 'Cancel',
  'overlay.confirm': 'Confirm',
  'overlay.close': 'Close',

  // Time (version list)
  'shell.time.justNow': 'just now', // *
  'shell.time.minutesAgo': '{n} min ago', // *

  // API errors (limits-and-demo-data §2; every error carries a next step)
  'shell.error.rateLimited': 'Too many attempts. Try again in {minutes} minutes.', // *
  'shell.error.messageTooLong': 'Over the {max}-character limit.', // *
  'shell.error.queueFull': 'Queue is full. Remove a queued message first.',
  'shell.error.storageFull': "Storage is full. New generations can't start. Existing projects keep working.", // *
  'shell.error.notFound': "Couldn't find this project. Check recent projects on the Home page.",
  'shell.error.badRequest': 'Invalid request. Fix it and try again.', // *
  'shell.error.conflict': 'The state has moved on — nothing to do here.', // *
  'shell.error.internal': 'Something went wrong on the server. Try again later.', // *
  'shell.error.network': "Can't reach the server. Check the network and try again.", // *
  'shell.error.sendFailed': "This message didn't go through. Your text is still here — just send it again.", // *
}
