// Fail-closed contract construction for every protocol-v1 raw fixture family.
//
// Direct, faithful port of imbra's src/imbra/language/model.py, authority.py, and
// semantics.py `__post_init__` validation, plus the `_BUILDERS` table in
// src/imbra/language/conformance.py -- mirroring the TypeScript sibling
// (apps/client-contracts/typescript/src/contracts.ts) field-for-field. Each `build*` function
// takes a `RawJSON` payload (as read from a fixture file) and either returns normally or throws
// `ContractError`, matching the Python reference's accept/reject behavior. Keep all three in
// sync if the Python modules change.

import Foundation

public struct ContractError: Error, CustomStringConvertible {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

private let schemaVersionConst = "1.0.0"
private let idPattern = try! NSRegularExpression(pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
private let sha256Pattern = try! NSRegularExpression(pattern: "^[0-9a-f]{64}$")
private let effects: Set<String> = ["pure", "read", "write", "external", "privileged"]
private let resultStatuses: Set<String> = [
    "satisfied", "partial", "unsupported", "insufficient", "conflicted",
    "not_identifiable", "budget_exhausted", "failed", "cancelled",
]

private func matches(_ pattern: NSRegularExpression, _ value: String) -> Bool {
    pattern.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil
}

private func requireObject(_ value: RawJSON?, _ label: String) throws -> [String: RawJSON] {
    guard case .object(let object)? = value else { throw ContractError("\(label) must be an object") }
    return object
}

private func requireArray(_ value: RawJSON?, _ label: String) throws -> [RawJSON] {
    guard case .array(let array)? = value else { throw ContractError("\(label) must be an array") }
    return array
}

private func canonicalText(_ value: RawJSON?, _ label: String, nonempty: Bool = true) throws -> String {
    guard case .string(let text)? = value else { throw ContractError("\(label) must be a string") }
    if nonempty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        throw ContractError("\(label) must be a non-empty string")
    }
    return text.precomposedStringWithCanonicalMapping
}

private func optionalNonempty(_ value: RawJSON?, _ label: String) throws -> String? {
    guard let value, !isNull(value) else { return nil }
    return try canonicalText(value, label)
}

private func isNull(_ value: RawJSON) -> Bool {
    if case .null = value { return true }
    return false
}

private func stringTuple(_ value: RawJSON?, _ label: String, nonempty: Bool = false) throws -> [String] {
    let items = try requireArray(value, label)
    return try items.map { try canonicalText($0, "\(label) item", nonempty: nonempty) }
}

private func nonnegative(_ value: RawJSON?, _ label: String) throws -> Double {
    guard case .number(let number)? = value, number.isFinite, number >= 0 else {
        throw ContractError("\(label) must be finite and non-negative")
    }
    return number
}

private func nonnegativeInteger(_ value: RawJSON?, _ label: String) throws -> Int {
    guard case .number(let number)? = value, number.rounded() == number, number >= 0 else {
        throw ContractError("\(label) must be a non-negative integer")
    }
    return Int(number)
}

private func positiveInteger(_ value: RawJSON?, _ label: String) throws -> Int {
    guard case .number(let number)? = value, number.rounded() == number, number >= 1 else {
        throw ContractError("\(label) must be a positive integer")
    }
    return Int(number)
}

private func sha256Value(_ value: RawJSON?, _ label: String) throws -> String {
    guard case .string(let text)? = value, matches(sha256Pattern, text) else {
        throw ContractError("\(label) must be a lowercase 64-character hexadecimal digest")
    }
    return text
}

private func requireId(_ value: RawJSON?, _ label: String) throws -> String {
    guard case .string(let text)? = value, matches(idPattern, text) else {
        throw ContractError("\(label) must be a portable non-empty identifier")
    }
    return text
}

private func isNamespacedExtensionKey(_ value: String) -> Bool {
    guard let index = value.firstIndex(of: ":"), index != value.startIndex else { return false }
    return value.index(after: index) != value.endIndex
}

private func effectValue(_ value: RawJSON?, _ label: String) throws -> String {
    guard case .string(let text)? = value, effects.contains(text) else {
        throw ContractError("\(label) contains an invalid effect")
    }
    return text
}

private func effectTuple(_ value: RawJSON?, _ label: String) throws -> [String] {
    let items = try requireArray(value, label).map { try effectValue($0, label) }
    if items.isEmpty { throw ContractError("\(label) must not be empty") }
    if Set(items).count != items.count { throw ContractError("\(label) must contain unique effects") }
    return items
}

private func finiteNumber(_ value: RawJSON?, _ label: String) throws -> Double {
    guard case .number(let number)? = value, number.isFinite else { throw ContractError("\(label) must be finite") }
    return number
}

// -- common: authority, budget ------------------------------------------------------------

public func buildAuthority(_ payload: RawJSON) throws -> Void {
    let record = try requireObject(payload, "authority")
    let principals = try stringTuple(record["principals"], "principals")
    let readableScopes = try stringTuple(record["readable_scopes"], "readable_scopes")
    let writableScopes = try stringTuple(record["writable_scopes"], "writable_scopes")
    let approvals = try stringTuple(record["approvals"], "approvals")
    for (values, label) in [
        (principals, "principals"), (readableScopes, "readable_scopes"),
        (writableScopes, "writable_scopes"), (approvals, "approvals"),
    ] {
        if Set(values).count != values.count { throw ContractError("\(label) must contain unique values") }
    }
    let allowedEffects = try effectTuple(record["allowed_effects"], "allowed_effects")
    if Set(allowedEffects).count != allowedEffects.count {
        throw ContractError("allowed_effects must contain unique values")
    }
}

public func buildResourceBudget(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "budget")
    _ = try nonnegative(record["wall_seconds"], "wall_seconds")
    _ = try nonnegative(record["cpu_seconds"], "cpu_seconds")
    _ = try nonnegative(record["accelerator_seconds"], "accelerator_seconds")
    _ = try nonnegativeInteger(record["memory_bytes"], "memory_bytes")
    _ = try nonnegativeInteger(record["storage_bytes"], "storage_bytes")
    _ = try nonnegativeInteger(record["network_bytes"], "network_bytes")
    _ = try nonnegativeInteger(record["tokens"], "tokens")
    _ = try nonnegative(record["cost"], "cost")
    _ = try nonnegativeInteger(record["child_depth"], "child_depth")
}

// -- language: ArtifactRef, CapabilityRef, Problem, ProgramNode, Program, Result ---------

public func buildArtifactRef(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "artifact_ref")
    _ = try canonicalText(record["artifact_id"], "artifact_id")
    _ = try canonicalText(record["schema_id"], "schema_id")
    _ = try canonicalText(record["schema_version"], "schema_version")
    _ = try canonicalText(record["media_type"] ?? .string("application/json"), "media_type")
    _ = try sha256Value(record["content_sha256"], "content_sha256")
    _ = try positiveInteger(record["revision"] ?? .number(1), "revision")
    if let sizeBytes = record["size_bytes"], !isNull(sizeBytes) {
        _ = try nonnegativeInteger(sizeBytes, "size_bytes")
    }
}

public func buildCapabilityRef(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "capability_ref")
    _ = try canonicalText(record["capability_id"], "capability_id")
    _ = try canonicalText(record["version"], "version")
    _ = try canonicalText(record["input_schema"], "input_schema")
    _ = try canonicalText(record["output_schema"], "output_schema")
    let effectsList = try effectTuple(record["effects"] ?? .array([.string("pure")]), "effects")
    if Set(effectsList).count != effectsList.count {
        throw ContractError("capability effects must be non-empty and unique")
    }
    if let verifier = record["verifier"], !isNull(verifier) {
        _ = try canonicalText(verifier, "verifier", nonempty: false)
    }
}

public func buildProblem(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "problem")
    _ = try canonicalText(record["problem_id"], "problem_id")
    _ = try canonicalText(record["objective"], "objective")
    _ = try canonicalText(record["output_schema"], "output_schema")
    let acceptance = try requireObject(record["acceptance"] ?? .object([:]), "acceptance")
    if acceptance.isEmpty { throw ContractError("acceptance must be explicit") }
    _ = try stringTuple(record["evidence"] ?? .array([]), "evidence")
    for item in try requireArray(record["inputs"] ?? .array([]), "inputs") {
        try buildArtifactRef(item)
    }
    if let authority = record["authority"] { try buildAuthority(authority) }
    if let budget = record["budget"] { try buildResourceBudget(budget) }
    _ = try optionalNonempty(record["parent_problem_id"], "parent_problem_id")
    let extensions = try requireObject(record["extensions"] ?? .object([:]), "extensions")
    for key in extensions.keys where !isNamespacedExtensionKey(key) {
        throw ContractError("extension keys must be namespaced as '<namespace>:<name>'")
    }
    if let schemaVersion = record["schema_version"] {
        try requireVersionMatches(schemaVersion)
    }
}

private func requireVersionMatches(_ value: RawJSON) throws {
    guard case .string(let text) = value, text == schemaVersionConst else {
        throw ContractError("schema_version must be \(schemaVersionConst)")
    }
}

public func buildProgramNode(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "program_node")
    _ = try canonicalText(record["node_id"], "node_id")
    let operation = try canonicalText(record["operation"], "operation")
    var hasCapability = false
    if let capability = record["capability"], !isNull(capability) {
        try buildCapabilityRef(capability)
        hasCapability = true
    }
    let dependencies = try stringTuple(record["dependencies"] ?? .array([]), "dependencies", nonempty: true)
    if Set(dependencies).count != dependencies.count { throw ContractError("node dependencies must be unique") }
    _ = try stringTuple(record["input_refs"] ?? .array([]), "input_refs", nonempty: true)
    var hasChildProblem = false
    if let childProblem = record["child_problem"], !isNull(childProblem) {
        try buildProblem(childProblem)
        hasChildProblem = true
    }
    guard case .bool? = record["terminal"] ?? .bool(false) else {
        throw ContractError("terminal must be boolean")
    }
    if operation == "delegate" && !hasChildProblem {
        throw ContractError("delegate nodes require a child problem")
    }
    if operation == "call" && !hasCapability {
        throw ContractError("call nodes require a capability")
    }
}

public func buildProgram(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "program")
    _ = try canonicalText(record["program_id"], "program_id")
    _ = try canonicalText(record["problem_id"], "problem_id")
    _ = try canonicalText(record["architecture_epoch"], "architecture_epoch")
    let nodesRaw = try requireArray(record["nodes"], "nodes")
    if nodesRaw.isEmpty { throw ContractError("program requires at least one node") }
    for node in nodesRaw { try buildProgramNode(node) }

    // Re-walk nodes for cross-node structural checks (id uniqueness, dependency ordering,
    // terminal presence), mirroring model.py's Program.__post_init__ exactly.
    var nodeIds: [String] = []
    var terminals: [Bool] = []
    var dependenciesByNode: [[String]] = []
    for node in nodesRaw {
        let record = try requireObject(node, "program_node")
        nodeIds.append(try canonicalText(record["node_id"], "node_id"))
        if case .bool(let terminal)? = record["terminal"] { terminals.append(terminal) } else { terminals.append(false) }
        dependenciesByNode.append(try stringTuple(record["dependencies"] ?? .array([]), "dependencies", nonempty: true))
    }
    if Set(nodeIds).count != nodeIds.count { throw ContractError("program node ids must be unique") }
    _ = try positiveInteger(record["revision"] ?? .number(1), "revision")
    if let parentSha = record["parent_program_sha256"], !isNull(parentSha) {
        _ = try sha256Value(parentSha, "parent_program_sha256")
    }
    if let schemaVersion = record["schema_version"] { try requireVersionMatches(schemaVersion) }
    var known = Set<String>()
    for (index, nodeId) in nodeIds.enumerated() {
        if !dependenciesByNode[index].allSatisfy({ known.contains($0) }) {
            throw ContractError("node \(nodeId) has missing or forward dependencies")
        }
        known.insert(nodeId)
    }
    if !terminals.contains(true) { throw ContractError("program requires a terminal node") }
}

public func buildResult(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "result")
    _ = try canonicalText(record["problem_id"], "problem_id")
    guard case .string(let status)? = record["status"], resultStatuses.contains(status) else {
        throw ContractError("status must be a ResultStatus")
    }
    var hasOutput = false
    if let output = record["output"], !isNull(output) {
        try buildArtifactRef(output)
        hasOutput = true
    }
    for item in try requireArray(record["evidence"] ?? .array([]), "evidence") { try buildArtifactRef(item) }
    let limitations = try stringTuple(record["limitations"] ?? .array([]), "limitations", nonempty: true)
    let unresolved = try stringTuple(record["unresolved"] ?? .array([]), "unresolved", nonempty: true)
    _ = try optionalNonempty(record["run_id"], "run_id")
    if let schemaVersion = record["schema_version"] { try requireVersionMatches(schemaVersion) }
    if status == "satisfied" && !hasOutput { throw ContractError("satisfied results require an output") }
    if status != "satisfied" && limitations.isEmpty && unresolved.isEmpty {
        throw ContractError("non-satisfied results require a limitation or unresolved condition")
    }
}

// -- authority: EffectApproval, ExecutionDisclosure, AuthorizationReceipt ----------------

private func approvalEffect(_ approvalId: String) throws -> String {
    let parts = approvalId.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
    guard parts.count >= 3, parts[0] == "approval", !parts[2...].joined(separator: ":").isEmpty else {
        throw ContractError("approval_id must use 'approval:<effect>:<issuer-opaque-id>'")
    }
    guard effects.contains(parts[1]) else { throw ContractError("approval_id contains an invalid bound effect") }
    return parts[1]
}

public func buildEffectApproval(_ payload: RawJSON) throws -> (effect: String, approvalId: String) {
    let record = try requireObject(payload, "effect_approval")
    let declaredEffect = try effectValue(record["effect"], "effect")
    let approvalId = try canonicalText(record["approval_id"], "approval_id")
    guard try approvalEffect(approvalId) == declaredEffect else {
        throw ContractError("approval_id is not bound to its declared effect")
    }
    return (declaredEffect, approvalId)
}

public func buildExecutionDisclosure(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "execution_disclosure")
    try buildAuthority(record["authority"] ?? .object([:]))
    try buildResourceBudget(record["budget"] ?? .object([:]))
    let effectsList = try effectTuple(record["effects"], "disclosed effects")
    _ = effectsList
    let approvalsRaw = try requireArray(record["approvals"] ?? .array([]), "approvals")
    let approvals = try approvalsRaw.map { try buildEffectApproval($0) }
    let approvalIds = approvals.map { $0.approvalId }
    if Set(approvalIds).count != approvalIds.count { throw ContractError("an approval identifier cannot be reused") }
    let approvalEffects = approvals.map { $0.effect }
    if Set(approvalEffects).count != approvalEffects.count { throw ContractError("each effect must have exactly one approval") }
}

public func buildAuthorizationReceipt(_ payload: RawJSON) throws {
    // Mirrors imbra.language.authority.AuthorizationReceipt, which has no __post_init__ at all;
    // see protocols/v1/NOTES.md's "Known gaps" section. Deliberately no extra validation here.
    let record = try requireObject(payload, "authorization_receipt")
    _ = try canonicalText(record["capability_id"], "capability_id", nonempty: false)
    _ = try canonicalText(record["capability_version"], "capability_version", nonempty: false)
    try buildAuthority(record["authority"] ?? .object([:]))
    try buildResourceBudget(record["budget"] ?? .object([:]))
    for item in try requireArray(record["effects"], "effects") { _ = try effectValue(item, "effects") }
    for item in try requireArray(record["approvals"], "approvals") { _ = try buildEffectApproval(item) }
}

// -- quantitative-semantics: 13 families ---------------------------------------------------

public func buildConstraintSpec(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "constraint_spec")
    var lower: Double?
    var upper: Double?
    if let lowerRaw = record["lower"], !isNull(lowerRaw) { lower = try finiteNumber(lowerRaw, "constraint lower bound") }
    if let upperRaw = record["upper"], !isNull(upperRaw) { upper = try finiteNumber(upperRaw, "constraint upper bound") }
    if let lower, let upper, lower > upper { throw ContractError("constraint lower bound exceeds upper bound") }
    let allowedValues = try requireArray(record["allowed_values"] ?? .array([]), "allowed_values")
    var seen = Set<String>()
    for value in allowedValues {
        let key = debugKey(value)
        if !seen.insert(key).inserted { throw ContractError("constraint allowed_values must be unique") }
    }
}

private func debugKey(_ value: RawJSON) -> String {
    switch value {
    case .null: return "null"
    case .bool(let v): return "b:\(v)"
    case .number(let v): return "n:\(v)"
    case .string(let v): return "s:\(v)"
    default: return "x"
    }
}

private let transformKinds: Set<String> = ["identity", "log", "logit", "affine"]

public func buildTransformSpec(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "transform_spec")
    var kind = "identity"
    if case .string(let text)? = record["kind"] { kind = text }
    if !transformKinds.contains(kind) { throw ContractError("transform kind is invalid") }
    let scale = try finiteNumber(record["scale"] ?? .number(1.0), "transform scale")
    _ = try finiteNumber(record["offset"] ?? .number(0.0), "transform offset")
    let lower = try finiteNumber(record["lower"] ?? .number(0.0), "transform lower")
    let upper = try finiteNumber(record["upper"] ?? .number(1.0), "transform upper")
    if kind == "affine" && scale == 0 { throw ContractError("affine transform scale cannot be zero") }
    if kind == "logit" && lower >= upper { throw ContractError("logit transform requires lower < upper") }
}

public func buildPriorSpec(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "prior_spec")
    _ = try requireId(record["id"], "prior id")
    _ = try requireId(record["family"], "prior family")
    var unit = "1"
    if case .string(let text)? = record["unit"] { unit = text }
    if unit.isEmpty { throw ContractError("prior unit is required; use '1' for dimensionless") }
    _ = try requireObject(record["parameters"] ?? .object([:]), "parameters")
    _ = try optionalNonempty(record["source_ref"], "source_ref")
}

private let valueRoles: Set<String> = ["fixed", "free", "observed", "latent", "derived", "controlled"]

public func buildValueSpec(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "value_spec")
    _ = try requireId(record["id"], "value id")
    guard case .string(let role)? = record["role"], valueRoles.contains(role) else {
        throw ContractError("value role is invalid")
    }
    guard case .string(let unit)? = record["unit"], !unit.isEmpty else {
        throw ContractError("value unit is required; use '1' for dimensionless")
    }
    let shapeRaw = try requireArray(record["shape"] ?? .array([]), "shape")
    for item in shapeRaw {
        guard case .number(let n) = item, n.rounded() == n, n > 0 else {
            throw ContractError("value shape dimensions must be positive integers")
        }
    }
    try buildTransformSpec(record["transform"] ?? .object([:]))
    var hasConstraint = false
    var constraintValueOk = true
    if let constraint = record["constraint"], !isNull(constraint) {
        try buildConstraintSpec(constraint)
        hasConstraint = true
        if let value = record["value"], !isNull(value) {
            constraintValueOk = try constraintAccepts(constraint, value)
        }
    }
    var hasPrior = false
    if let prior = record["prior"], !isNull(prior) {
        try buildPriorSpec(prior)
        hasPrior = true
    }
    let hasValue = (record["value"].map { !isNull($0) }) ?? false
    let expression = try optionalNonempty(record["expression"], "expression")
    let dependencies = try stringTuple(record["dependencies"] ?? .array([]), "dependencies")
    if (role == "free" || role == "latent") && !hasPrior {
        throw ContractError("\(role) values require a prior")
    }
    if (role == "fixed" || role == "controlled") && !hasValue {
        throw ContractError("\(role) values require a value")
    }
    if role == "derived" && (expression == nil || dependencies.isEmpty) {
        throw ContractError("derived values require an expression and dependencies")
    }
    if role != "derived" && (expression != nil || !dependencies.isEmpty) {
        throw ContractError("only derived values may declare expression dependencies")
    }
    if ["fixed", "controlled", "observed", "derived"].contains(role) && hasPrior {
        throw ContractError("\(role) values cannot declare a prior")
    }
    if hasConstraint && !constraintValueOk { throw ContractError("value violates its declared constraint") }
}

private func constraintAccepts(_ constraintPayload: RawJSON, _ value: RawJSON) throws -> Bool {
    let record = try requireObject(constraintPayload, "constraint_spec")
    let allowedValues = try requireArray(record["allowed_values"] ?? .array([]), "allowed_values")
    let values: [RawJSON]
    if case .array(let items) = value { values = items } else { values = [value] }
    for item in values {
        if !allowedValues.isEmpty && !allowedValues.contains(where: { debugKey($0) == debugKey(item) }) {
            return false
        }
        guard case .number(let number) = item else { continue }
        var lowerInclusive = true
        var upperInclusive = true
        if case .bool(let v)? = record["lower_inclusive"] { lowerInclusive = v }
        if case .bool(let v)? = record["upper_inclusive"] { upperInclusive = v }
        if case .number(let lower)? = record["lower"] {
            if lowerInclusive ? number < lower : number <= lower { return false }
        }
        if case .number(let upper)? = record["upper"] {
            if upperInclusive ? number > upper : number >= upper { return false }
        }
    }
    return true
}

public func buildLikelihoodSpec(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "likelihood_spec")
    _ = try requireId(record["id"], "likelihood id")
    _ = try requireId(record["family"], "likelihood family")
    let observationIds = try stringTuple(record["observation_ids"], "observation_ids")
    if observationIds.isEmpty || Set(observationIds).count != observationIds.count {
        throw ContractError("likelihood requires unique observation ids")
    }
    _ = try requireObject(record["parameters"] ?? .object([:]), "parameters")
    _ = try optionalNonempty(record["discrepancy_ref"], "discrepancy_ref")
}

public func buildObservationSpec(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "observation_spec")
    let id = try requireId(record["id"], "observation id")
    _ = try requireId(record["value_spec_id"], "observation value id")
    guard case .string(let contentDigest)? = record["content_digest"], matches(sha256Pattern, contentDigest) else {
        throw ContractError("observation content digest and data reference are required")
    }
    guard case .string(let dataRef)? = record["data_ref"], !dataRef.isEmpty else {
        throw ContractError("observation content digest and data reference are required")
    }
    let likelihoodRecord = try requireObject(record["likelihood"], "likelihood")
    let observationIds = try stringTuple(likelihoodRecord["observation_ids"], "observation_ids")
    try buildLikelihoodSpec(record["likelihood"] ?? .object([:]))
    if !observationIds.contains(id) {
        throw ContractError("observation likelihood must reference the observation id")
    }
    if let measurementUncertainty = record["measurement_uncertainty"], !isNull(measurementUncertainty) {
        guard case .number(let n) = measurementUncertainty, n.isFinite, n >= 0 else {
            throw ContractError("measurement uncertainty must be finite and nonnegative")
        }
    }
    _ = try optionalNonempty(record["unit"], "unit")
}

private let uncertaintyKinds: Set<String> = ["aleatoric", "epistemic", "measurement", "model_discrepancy", "numerical"]

public func buildUncertaintyComponent(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "uncertainty_component")
    _ = try requireId(record["id"], "uncertainty id")
    guard case .string(let kind)? = record["kind"], uncertaintyKinds.contains(kind) else {
        throw ContractError("uncertainty kind is invalid")
    }
    let hasValue = (record["value"].map { !isNull($0) }) ?? false
    let hasDigest = (record["artifact_digest"].map { !isNull($0) }) ?? false
    if hasValue == hasDigest {
        throw ContractError("uncertainty requires exactly one scalar value or artifact digest")
    }
    if hasValue {
        guard case .number(let n)? = record["value"], n.isFinite, n >= 0 else {
            throw ContractError("uncertainty scalar must be finite and nonnegative")
        }
    }
    if hasDigest {
        _ = try sha256Value(record["artifact_digest"], "uncertainty artifact digest")
    }
    _ = try canonicalText(record["measure"], "measure", nonempty: false)
}

public func buildPosteriorArtifact(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "posterior_artifact")
    _ = try requireId(record["id"], "posterior id")
    let valuesRaw = try requireArray(record["values"], "values")
    let observationsRaw = try requireArray(record["observations"], "observations")
    guard case .string? = record["method"] else { throw ContractError("posterior values, observations, and method are required") }
    if valuesRaw.isEmpty || observationsRaw.isEmpty {
        throw ContractError("posterior values, observations, and method are required")
    }
    for value in valuesRaw { try buildValueSpec(value) }
    for observation in observationsRaw { try buildObservationSpec(observation) }
    var valueIds: [String] = []
    for value in valuesRaw {
        let valueRecord = try requireObject(value, "value_spec")
        valueIds.append(try canonicalText(valueRecord["id"], "value id"))
    }
    var observationIds: [String] = []
    var observationValueIds: [String] = []
    for observation in observationsRaw {
        let obsRecord = try requireObject(observation, "observation_spec")
        observationIds.append(try canonicalText(obsRecord["id"], "observation id"))
        observationValueIds.append(try canonicalText(obsRecord["value_spec_id"], "observation value id"))
    }
    if Set(valueIds).count != valueIds.count || Set(observationIds).count != observationIds.count {
        throw ContractError("posterior value and observation ids must be unique")
    }
    let valueIdSet = Set(valueIds)
    if observationValueIds.contains(where: { !valueIdSet.contains($0) }) {
        throw ContractError("posterior observation references an unknown value")
    }
    try buildLikelihoodSpec(record["likelihood"] ?? .object([:]))
    let likelihoodRecord = try requireObject(record["likelihood"], "likelihood")
    let likelihoodIds = Set(try stringTuple(likelihoodRecord["observation_ids"], "observation_ids"))
    if likelihoodIds != Set(observationIds) {
        throw ContractError("posterior likelihood must close over exactly its observations")
    }
    if let sampleDigest = record["sample_digest"], !isNull(sampleDigest) {
        _ = try sha256Value(sampleDigest, "posterior sample digest")
    }
    _ = try requireObject(record["summary"], "summary")
    _ = try requireObject(record["diagnostics"] ?? .object([:]), "diagnostics")
    for item in try requireArray(record["uncertainty"], "uncertainty") { try buildUncertaintyComponent(item) }
}

public func buildPredictiveArtifact(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "predictive_artifact")
    _ = try requireId(record["id"], "predictive id")
    _ = try sha256Value(record["posterior_identity"], "predictive posterior identity")
    _ = try sha256Value(record["content_digest"], "predictive content identity")
    let targetValueIds = try stringTuple(record["target_value_ids"], "target_value_ids")
    guard case .string? = record["method"] else { throw ContractError("predictive targets and method are required") }
    if targetValueIds.isEmpty { throw ContractError("predictive targets and method are required") }
    for item in try requireArray(record["uncertainty"], "uncertainty") { try buildUncertaintyComponent(item) }
}

public func buildCalibrationArtifact(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "calibration_artifact")
    _ = try requireId(record["id"], "calibration id")
    guard case .string(let targetIdentity)? = record["target_identity"], matches(sha256Pattern, targetIdentity) else {
        throw ContractError("calibration target, method, and metrics are required")
    }
    guard case .string? = record["method"] else {
        throw ContractError("calibration target, method, and metrics are required")
    }
    let metrics = try requireObject(record["metrics"], "metrics")
    if metrics.isEmpty { throw ContractError("calibration target, method, and metrics are required") }
    _ = try requireObject(record["slice"] ?? .object([:]), "slice")
}

public func buildDecisionArtifact(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "decision_artifact")
    _ = try requireId(record["id"], "decision id")
    let alternatives = try stringTuple(record["alternatives"], "alternatives")
    if alternatives.count < 2 || Set(alternatives).count != alternatives.count {
        throw ContractError("decision alternatives must contain at least two unique values")
    }
    guard case .string(let selected)? = record["selected"] else {
        throw ContractError("decision selection and utility must close over the alternatives")
    }
    let utility = try requireObject(record["utility"], "utility")
    let alternativeSet = Set(alternatives)
    let utilityKeys = Set(utility.keys)
    if !alternatives.contains(selected) || utilityKeys != alternativeSet {
        throw ContractError("decision selection and utility must close over the alternatives")
    }
    guard case .string(let posteriorIdentity)? = record["posterior_identity"], matches(sha256Pattern, posteriorIdentity) else {
        throw ContractError("decision posterior identity and risk measure are required")
    }
    guard case .string? = record["risk_measure"] else {
        throw ContractError("decision posterior identity and risk measure are required")
    }
    for value in utility.values {
        guard case .number(let n) = value, n.isFinite else {
            throw ContractError("decision utility values must be finite")
        }
    }
    _ = try stringTuple(record["assumptions"] ?? .array([]), "assumptions")
}

public func buildCapabilityExtension(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "capability_extension")
    _ = try requireId(record["id"], "capability extension id")
    _ = try requireId(record["owner_project"], "capability extension owner")
    _ = try requireId(record["maturity"], "capability extension maturity")
    guard case .string(let inputUri)? = record["input_schema_uri"], !inputUri.trimmingCharacters(in: .whitespaces).isEmpty else {
        throw ContractError("capability extension input and output schema URIs are required")
    }
    guard case .string(let outputUri)? = record["output_schema_uri"], !outputUri.trimmingCharacters(in: .whitespaces).isEmpty else {
        throw ContractError("capability extension input and output schema URIs are required")
    }
}

public func buildTraceEvent(_ payload: RawJSON) throws {
    let record = try requireObject(payload, "trace_event")
    _ = try requireId(record["trace_id"], "trace id")
    _ = try requireId(record["event_type"], "trace event type")
    guard case .number(let sequence)? = record["sequence"], sequence.rounded() == sequence, sequence >= 0 else {
        throw ContractError("trace sequence must be a nonnegative integer")
    }
    _ = try sha256Value(record["semantic_identity"], "trace semantic identity")
    _ = try requireObject(record["payload"], "payload")
    guard case .string(let occurredAt)? = record["occurred_at"] else {
        throw ContractError("trace occurred_at must be an RFC 3339 timestamp")
    }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let formatterNoFraction = ISO8601DateFormatter()
    formatterNoFraction.formatOptions = [.withInternetDateTime]
    guard formatter.date(from: occurredAt) != nil || formatterNoFraction.date(from: occurredAt) != nil else {
        throw ContractError("trace occurred_at must include a timezone")
    }
}

// -- the builder table, keyed exactly like imbra.language.conformance._BUILDERS ----------

public let contractBuilders: [String: (RawJSON) throws -> Void] = [
    "artifact_ref": buildArtifactRef,
    "capability_ref": buildCapabilityRef,
    "problem": buildProblem,
    "program": buildProgram,
    "result": buildResult,
    "authority": buildAuthority,
    "budget": buildResourceBudget,
    "effect_approval": { _ = try buildEffectApproval($0) },
    "execution_disclosure": buildExecutionDisclosure,
    "authorization_receipt": buildAuthorizationReceipt,
    "constraint_spec": buildConstraintSpec,
    "transform_spec": buildTransformSpec,
    "prior_spec": buildPriorSpec,
    "value_spec": buildValueSpec,
    "likelihood_spec": buildLikelihoodSpec,
    "observation_spec": buildObservationSpec,
    "uncertainty_component": buildUncertaintyComponent,
    "posterior_artifact": buildPosteriorArtifact,
    "predictive_artifact": buildPredictiveArtifact,
    "calibration_artifact": buildCalibrationArtifact,
    "decision_artifact": buildDecisionArtifact,
    "capability_extension": buildCapabilityExtension,
    "trace_event": buildTraceEvent,
]
