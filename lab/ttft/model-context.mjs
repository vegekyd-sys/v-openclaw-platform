// Model payload selection from session-accessor.sqlite-model-context.ts. The deployed window
// reader additionally passes its view name to both the indexed and fallback snapshot readers.
export const modelContext = String.raw`const MODEL_CONTEXT_BATCH_SIZE = 256;
function hydrateModelContext({ header, entries, db, base, }) {
	const payloads = new Map();
	const pending = new Map();
	let omitCheckpoint = false;
	function flush() {
		if (!pending.size) {
			return;
		}
		const query = base
			.select((eb) => [
			"seq",
			projectModelContextEventSql(eb.ref("event_json"), sql.val(omitCheckpoint ? 1 : 0)).as("event_json"),
		])
			.where("seq", "in", [...pending.keys()]);
		for (const row of iterateSqliteQuerySync(db, query)) {
			const entry = pending.get(row.seq);
			if (!entry) {
				throw new Error("Unexpected session context payload");
			}
			// SAFETY: The payload is projected by SQLite for this navigation row in the same snapshot.
			payloads.set(entry, {
				...JSON.parse(row.event_json),
				parentId: entry.parentId,
			});
			pending.delete(row.seq);
		}
		if (pending.size) {
			throw new Error("Missing session context payload");
		}
	}
	for (const { entry, context } of iterateSessionContextEntries(entries)) {
		const omit = context !== "current" &&
			entry.type === "message" &&
			entry.message.role === "assistant" &&
			isCompactionReplayCheckpoint(entry.message.providerReplay);
		// Each batch uses one projection. Never load an invalidated checkpoint into JS, or
		// drop the valid replay state after a cut. Navigation order remains authoritative.
		if (omit !== omitCheckpoint || pending.size >= MODEL_CONTEXT_BATCH_SIZE) {
			flush();
		}
		omitCheckpoint = omit;
		pending.set(entry.seq, entry);
	}
	flush();
	return [...(header ? [header] : []), ...entries.map((entry) => payloads.get(entry) ?? entry)];
}
/** Read a transient context without opening the writer lifecycle or copying native evidence. */
function readSessionTranscriptModelContext(scope) {
	const result = withTranscriptContextSnapshot(scope, "model-context", hydrateModelContext);
	return result.found ? result.value : [];
}
/** Consume full-fidelity context lazily inside one read snapshot, never retaining raw history. */
function readSessionTranscriptContextMessages(scope, read) {
	const result = withTranscriptContextSnapshot(scope, "transcript", ({ header, entries, db, base }) => {
		// A reader can stop or throw after any message. Do not batch native evidence.
		const readPayload = prepareSqliteQuerySync(db, (parameter) => base.select("event_json").where("seq", "=", parameter((seq) => seq)));
		const messages = iterateSessionContextMessages(entries, (entry) => {
			const row = readPayload(entry.seq).rows[0];
			if (!row) {
				throw new Error("Missing session context payload");
			}
			// SAFETY: The canonical payload is selected by its navigation row in this snapshot.
			return { ...JSON.parse(row.event_json), parentId: entry.parentId };
		});
		try {
			return read(messages, header);
		}
		finally {
			// Retained iterators cannot read after the snapshot closes, including early rejection.
			messages.return(undefined);
		}
	});
	return result.found ? result.value : read([], undefined);
}
`;
