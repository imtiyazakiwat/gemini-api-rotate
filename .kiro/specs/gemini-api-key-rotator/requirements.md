# Requirements Document

## Introduction

The Gemini API Key Rotator is a multi-tenant web application that lets authenticated users register multiple Google Gemini API keys and have the application automatically rotate across them to maximize available quota. The application exposes Gemini-compatible text generation endpoints (both streaming and non-streaming) that internally select a healthy key, forward the request to Google's Gemini API, and rotate to another key when the active key is rate-limited, exhausted, or invalid.

The application is built with Next.js (App Router) and TypeScript, deployed on Vercel where API routes run as serverless functions. Firebase Authentication (email/password) handles identity, and Firebase Firestore (accessed server-side via firebase-admin) persists user-scoped keys, key health and quota state, the rotation pointer, and usage analytics. All key material is stored server-side, is never returned to the client in full, and all management and generation endpoints require authentication.

### Assumptions

The following reasonable assumptions are made in the absence of further clarification. They are recorded here rather than raised as questions:

1. **Key masking format**: When a key is displayed, the application reveals only the last 4 characters (for example `****abcd`); all other characters are masked.
2. **At-rest protection**: Keys are stored server-side in Firestore; the application treats Firestore access controls plus server-only access (firebase-admin, never the client SDK for keys) as the at-rest protection boundary, and additionally applies application-level encryption to the stored key value.
3. **Quota probe**: A "lightweight probe" is a minimal Gemini request (for example a `models.list` call or a single-token generation against the default model) used to classify a key as active, cooling, exhausted, or invalid without consuming meaningful quota.
4. **Rate-limit detection**: HTTP `429`, and upstream error bodies indicating quota or rate-limit exhaustion, are treated as the rotation trigger. HTTP `401`/`403` or `400 API_KEY_INVALID` responses are treated as an invalid key.
5. **Cooldown duration**: The cooldown period is read from the `KEY_COOLDOWN_MS` environment variable, defaulting to `3600000` (1 hour) when unset.
6. **Default model**: When a generation request does not specify a model, the value of `GEMINI_DEFAULT_MODEL` is used.
7. **Admin operations**: The `ADMIN_TOKEN` environment variable guards administrative/operational endpoints (such as system status) that are not scoped to a single end user.
8. **Cached-pointer freshness**: The cached current-key pointer is reused until the active key fails or until a configurable freshness window elapses, after which the key state is re-evaluated.
9. **Streaming transport**: Streaming responses are delivered using Server-Sent Events (SSE) compatible with the Gemini `streamGenerateContent` chunked response shape.

## Glossary

- **Rotator_System**: The complete server-side application, including authentication, key management, rotation, generation proxy, and analytics components.
- **Auth_Service**: The component that performs registration, login, logout, session validation, and route protection using Firebase Authentication.
- **Key_Manager**: The component that creates, lists, masks, and deletes a user's Gemini API keys and persists them in Firestore.
- **Quota_Checker**: The component that probes Gemini to determine each key's health and quota state.
- **Rotation_Engine**: The component that selects the active key, applies cooldowns, and advances to the next healthy key.
- **Generation_Proxy**: The component that exposes Gemini-compatible generation endpoints and forwards requests to Google's Gemini API using the active key.
- **Dashboard_UI**: The authenticated web interface that displays keys, statuses, the current active key, and analytics.
- **Analytics_Service**: The component that records and aggregates usage events (requests, successes, errors, rotations, token usage).
- **Playground_UI**: The authenticated test interface for sending prompts and viewing responses.
- **Gemini_API**: Google's upstream Gemini generative language API.
- **Upstream_Key**: A Google Gemini API key registered by a user and used to call the Gemini_API.
- **Key_State**: The classification of an Upstream_Key as one of `active`, `cooling`, `exhausted`, or `invalid`.
- **Cooldown_Period**: The duration, in milliseconds, that a key remains in the `cooling` state, sourced from `KEY_COOLDOWN_MS` (default `3600000`).
- **Current_Key_Pointer**: The persisted reference to the Upstream_Key currently selected for serving requests for a given user.
- **Session**: An authenticated Firebase user session represented by a verifiable identity token.
- **User**: An authenticated person who owns a private set of Upstream_Keys and usage data.

## Requirements

### Requirement 1: User Authentication

**User Story:** As a new or returning user, I want to register, log in, and log out using my email and password, so that I can securely access my own keys and usage data.

#### Acceptance Criteria

1. WHEN a visitor submits a registration request with a valid email address and a password meeting the minimum length of 8 characters, THE Auth_Service SHALL create a Firebase Authentication account and establish a Session.
2. IF a visitor submits a registration request with an email that is already registered, THEN THE Auth_Service SHALL reject the request and return a message indicating the email is already in use.
3. IF a visitor submits a registration request with an invalid email format or a password shorter than 8 characters, THEN THE Auth_Service SHALL reject the request and return a validation error identifying the invalid field.
4. WHEN a registered user submits a login request with a correct email and password, THE Auth_Service SHALL establish a Session and return an authenticated identity token.
5. IF a user submits a login request with credentials that do not match an existing account, THEN THE Auth_Service SHALL reject the request and return an authentication error without revealing whether the email exists.
6. WHEN an authenticated user submits a logout request, THE Auth_Service SHALL terminate the Session and clear client-side authentication state.
7. WHILE a Session is unauthenticated, THE Rotator_System SHALL deny access to all key management, generation, dashboard, analytics, and playground resources and SHALL return an HTTP 401 status for protected endpoints.
8. WHEN a request is received for a protected resource with an expired or invalid identity token, THE Rotator_System SHALL deny access and return an HTTP 401 status.

### Requirement 2: Key Management

**User Story:** As an authenticated user, I want to add, view, label, and delete multiple Gemini API keys, so that I can control which keys the rotator uses on my behalf.

#### Acceptance Criteria

1. WHEN an authenticated user submits a new Upstream_Key with an optional label, THE Key_Manager SHALL store the key value server-side in Firestore associated with that user and return the stored record without the full key value.
2. WHEN an authenticated user requests the list of their keys, THE Key_Manager SHALL return each Upstream_Key with its label, masked value showing only the last 4 characters, Key_State, and last-checked time.
3. THE Key_Manager SHALL associate every Upstream_Key with the identifier of the authenticated user who created it.
4. WHEN an authenticated user requests deletion of one of their keys by identifier, THE Key_Manager SHALL remove that Upstream_Key from Firestore and exclude it from future rotation.
5. IF an authenticated user requests deletion of a key identifier that does not belong to that user, THEN THE Key_Manager SHALL deny the request and return an HTTP 404 status.
6. THE Key_Manager SHALL exclude the full plaintext key value from every API response and every client-facing payload.
7. IF an authenticated user submits a new key with an empty or whitespace-only key value, THEN THE Key_Manager SHALL reject the request and return a validation error.

### Requirement 3: Quota and Health Checking

**User Story:** As an authenticated user, I want each of my keys checked for quota and health, so that I know which keys are usable before they are needed.

#### Acceptance Criteria

1. WHEN the Quota_Checker probes an Upstream_Key, THE Quota_Checker SHALL classify the key into exactly one Key_State of `active`, `cooling`, `exhausted`, or `invalid`.
2. WHEN the Quota_Checker completes a probe of an Upstream_Key, THE Quota_Checker SHALL record the resulting Key_State and the last-checked timestamp in Firestore.
3. IF a probe of an Upstream_Key returns an HTTP 429 or an upstream quota-exhaustion error, THEN THE Quota_Checker SHALL set that key's Key_State to `exhausted`.
4. IF a probe of an Upstream_Key returns an HTTP 401, HTTP 403, or an invalid-API-key error, THEN THE Quota_Checker SHALL set that key's Key_State to `invalid`.
5. WHEN a probe of an Upstream_Key succeeds, THE Quota_Checker SHALL set that key's Key_State to `active` and record any reported remaining-capacity information returned by the Gemini_API.
6. WHEN an authenticated user requests a quota refresh for their keys, THE Quota_Checker SHALL probe each of that user's keys and return the updated Key_State for each.

### Requirement 4: Rotation with Cooling

**User Story:** As an authenticated user, I want the rotator to move to another healthy key when the current key is rate-limited or exhausted, so that my requests keep succeeding without manual intervention.

#### Acceptance Criteria

1. WHEN the Generation_Proxy receives an HTTP 429 or a quota-exhaustion error from the Gemini_API for the active key, THE Rotation_Engine SHALL set that key's Key_State to `cooling` and record a cooldown expiry equal to the current time plus the Cooldown_Period.
2. WHEN the active key enters the `cooling` state during a request, THE Rotation_Engine SHALL select the next healthy key and retry the request using that key.
3. WHILE an Upstream_Key's cooldown expiry is in the future, THE Rotation_Engine SHALL treat that key as unavailable for selection.
4. WHEN an Upstream_Key's cooldown expiry has passed, THE Rotation_Engine SHALL make that key eligible for selection again.
5. WHEN selecting a key for a request, THE Rotation_Engine SHALL choose among healthy keys using least-recently-used order so that load is distributed across available keys.
6. IF the Gemini_API returns an invalid-key error for the active key, THEN THE Rotation_Engine SHALL set that key's Key_State to `invalid`, exclude it from selection, and retry the request with the next healthy key.
7. IF all of a user's keys are in `cooling`, `exhausted`, or `invalid` states when a request is received, THEN THE Rotation_Engine SHALL stop attempting rotation and return an HTTP 429 status with a message indicating no healthy keys are available and, where known, the earliest cooldown expiry.

### Requirement 5: Current-Key Indexing and Caching

**User Story:** As an authenticated user, I want the rotator to remember the current active key, so that quota is not re-checked on every request and latency stays low.

#### Acceptance Criteria

1. WHEN the Rotation_Engine selects an active key for a user, THE Rotation_Engine SHALL persist the Current_Key_Pointer for that user in Firestore.
2. WHEN a generation request is received and the Current_Key_Pointer references a key whose Key_State is `active` and whose cached freshness window has not elapsed, THE Rotation_Engine SHALL reuse that key without performing a new quota probe.
3. WHEN the cached freshness window for the Current_Key_Pointer has elapsed, THE Rotation_Engine SHALL re-evaluate the active key's state before reusing it.
4. WHEN the key referenced by the Current_Key_Pointer fails with a rate-limit, exhaustion, or invalid-key error, THE Rotation_Engine SHALL advance the Current_Key_Pointer to the next healthy key and persist the updated pointer.
5. IF the Current_Key_Pointer references a key that has been deleted, THEN THE Rotation_Engine SHALL select a new healthy key and persist the updated Current_Key_Pointer.

### Requirement 6: Gemini-Compatible Generation API

**User Story:** As an authenticated user, I want Gemini-compatible text generation endpoints that support both streaming and non-streaming responses, so that I can use the rotator as a drop-in proxy for Google's Gemini API.

#### Acceptance Criteria

1. WHEN an authenticated user sends a non-streaming generation request in the Gemini request shape, THE Generation_Proxy SHALL forward the request to the Gemini_API using the active key and return a single JSON response in the Gemini response shape.
2. WHEN an authenticated user sends a streaming generation request, THE Generation_Proxy SHALL forward the request to the Gemini_API and stream the response chunks to the client using Server-Sent Events as they are received.
3. WHEN a generation request specifies a model, THE Generation_Proxy SHALL use the specified model when calling the Gemini_API.
4. WHERE a generation request does not specify a model, THE Generation_Proxy SHALL use the model named by the `GEMINI_DEFAULT_MODEL` environment variable.
5. IF an unauthenticated request is received at a generation endpoint, THEN THE Generation_Proxy SHALL reject the request and return an HTTP 401 status.
6. IF a user has no Upstream_Keys configured when a generation request is received, THEN THE Generation_Proxy SHALL reject the request and return an HTTP 400 status with a message indicating that no keys are configured.
7. IF the Gemini_API is unreachable or returns a network-level failure after all healthy keys have been attempted, THEN THE Generation_Proxy SHALL return an HTTP 502 status with an error message describing the upstream failure.
8. WHEN the Generation_Proxy returns a response to the client, THE Generation_Proxy SHALL exclude the value of the Upstream_Key used from the response payload and headers.

### Requirement 7: Dashboard

**User Story:** As an authenticated user, I want a dashboard showing my keys, their states, the current active key, and usage analytics, so that I can monitor rotation and quota at a glance.

#### Acceptance Criteria

1. WHEN an authenticated user opens the dashboard, THE Dashboard_UI SHALL display each Upstream_Key with its label, masked value, Key_State, and last-used time.
2. WHILE an Upstream_Key is in the `cooling` state, THE Dashboard_UI SHALL display the remaining cooldown time for that key.
3. WHEN an authenticated user opens the dashboard, THE Dashboard_UI SHALL indicate which Upstream_Key is the current active key referenced by the Current_Key_Pointer.
4. WHEN an authenticated user opens the dashboard, THE Dashboard_UI SHALL display per-key request counts, success counts, and error counts.
5. WHEN an authenticated user opens the dashboard, THE Dashboard_UI SHALL display aggregate totals across all of that user's keys for request counts, success counts, error counts, and rotation counts.
6. WHERE token usage is reported by the Gemini_API, THE Dashboard_UI SHALL display per-key and aggregate token usage.

### Requirement 8: Analytics

**User Story:** As an authenticated user, I want my usage tracked over time, so that I can understand request volume, errors, and how rotation is distributing load across my keys.

#### Acceptance Criteria

1. WHEN the Generation_Proxy completes a request, THE Analytics_Service SHALL record a usage event including the user identifier, the key used, the model, the outcome (success or error), and the timestamp.
2. WHEN the Rotation_Engine rotates from one key to another, THE Analytics_Service SHALL record a rotation event for the user.
3. WHERE the Gemini_API reports token usage for a completed request, THE Analytics_Service SHALL record the prompt token count and response token count for that request.
4. WHEN an authenticated user requests analytics for a time range, THE Analytics_Service SHALL return aggregated counts of requests, errors, and rotations grouped by time interval within that range.
5. WHEN an authenticated user requests analytics, THE Analytics_Service SHALL return only usage events belonging to that user.

### Requirement 9: Playground

**User Story:** As an authenticated user, I want a test interface to send prompts and view responses, so that I can verify the rotator works without writing my own client.

#### Acceptance Criteria

1. WHEN an authenticated user opens the playground, THE Playground_UI SHALL present a prompt input, a model selection dropdown, and a toggle for streaming versus non-streaming output.
2. WHEN an authenticated user submits a prompt with streaming disabled, THE Playground_UI SHALL send a non-streaming generation request and display the complete response when it is returned.
3. WHEN an authenticated user submits a prompt with streaming enabled, THE Playground_UI SHALL send a streaming generation request and display response chunks as they arrive.
4. WHEN the playground model dropdown is displayed, THE Playground_UI SHALL include the model named by `GEMINI_DEFAULT_MODEL` as the preselected option.
5. IF a generation request from the playground returns an error, THEN THE Playground_UI SHALL display the error message and the associated HTTP status.

### Requirement 10: Security and Tenant Isolation

**User Story:** As a user, I want my keys and data kept private and protected, so that no other user or client can read my secrets or access my usage.

#### Acceptance Criteria

1. THE Rotator_System SHALL store every Upstream_Key value server-side only and SHALL access key values exclusively through server-side code.
2. WHEN any endpoint returns data referencing an Upstream_Key, THE Rotator_System SHALL include only the masked value showing the last 4 characters.
3. THE Rotator_System SHALL persist each Upstream_Key value in an encrypted form rather than as plaintext.
4. WHEN an authenticated user requests keys, analytics, or generation, THE Rotator_System SHALL restrict the operation to resources owned by that user's identifier.
5. IF a request attempts to access or modify another user's keys, analytics, or current-key pointer, THEN THE Rotator_System SHALL deny the request and return an HTTP 403 or HTTP 404 status without disclosing whether the resource exists.
6. WHEN a request is received at an administrative endpoint, THE Rotator_System SHALL require a valid `ADMIN_TOKEN` and SHALL return an HTTP 401 status when the token is missing or incorrect.
