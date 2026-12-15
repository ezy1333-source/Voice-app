// Per-secret Key Vault access. Deployed after the secrets exist
// (scripts/deploy.mjs creates any missing ones first, never overwriting).
//
//   api app  : can READ anthropic-api-key, device-token-pepper, internal-call-key
//   mail app : can READ google-client-secret, internal-call-key
//              can READ and WRITE google-refresh-token (saved at sign-in)
//
// Neither app can see the other's secrets, and the api app has no way to
// get at the Google token at all.

param vaultName string
param apiPrincipalId string
param mailPrincipalId string

var secretsUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var secretsOfficer = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7')

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: vaultName
}

resource anthropicKey 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: 'anthropic-api-key'
}
resource pepper 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: 'device-token-pepper'
}
resource internalKey 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: 'internal-call-key'
}
resource googleSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: 'google-client-secret'
}
resource googleToken 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = {
  parent: vault
  name: 'google-refresh-token'
}

// ---- api app ----
resource apiAnthropic 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: anthropicKey
  name: guid(anthropicKey.id, apiPrincipalId, 'user')
  properties: { roleDefinitionId: secretsUser, principalId: apiPrincipalId, principalType: 'ServicePrincipal' }
}
resource apiPepper 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: pepper
  name: guid(pepper.id, apiPrincipalId, 'user')
  properties: { roleDefinitionId: secretsUser, principalId: apiPrincipalId, principalType: 'ServicePrincipal' }
}
resource apiInternal 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: internalKey
  name: guid(internalKey.id, apiPrincipalId, 'user')
  properties: { roleDefinitionId: secretsUser, principalId: apiPrincipalId, principalType: 'ServicePrincipal' }
}

// ---- mail app ----
resource mailGoogleSecret 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: googleSecret
  name: guid(googleSecret.id, mailPrincipalId, 'user')
  properties: { roleDefinitionId: secretsUser, principalId: mailPrincipalId, principalType: 'ServicePrincipal' }
}
resource mailInternal 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: internalKey
  name: guid(internalKey.id, mailPrincipalId, 'user')
  properties: { roleDefinitionId: secretsUser, principalId: mailPrincipalId, principalType: 'ServicePrincipal' }
}
resource mailGoogleToken 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: googleToken
  name: guid(googleToken.id, mailPrincipalId, 'officer')
  properties: { roleDefinitionId: secretsOfficer, principalId: mailPrincipalId, principalType: 'ServicePrincipal' }
}
