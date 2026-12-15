// Voice Inbox: everything in Azure, in one resource group, owned by you.
// Deployed by scripts/deploy.mjs. Safe to run again: it updates in place.
//
// What this makes:
//   - Log Analytics + Application Insights (30-day logs; no message text is logged)
//   - Storage account (code packages, the Functions runtime, weekly exports)
//   - Cosmos DB (free tier, Microsoft Entra sign-in only, daily backups)
//   - Key Vault (secrets; access granted per secret in access.bicep)
//   - Two Function apps on Flex Consumption:
//       api  : the phone talks to this one. Has no Google access at all.
//       mail : the only code that can reach Gmail, and only to create drafts.
//   - A monthly spending budget with email alerts

targetScope = 'resourceGroup'

@description('Short lowercase name used in resource names, e.g. "vi".')
@minLength(2)
@maxLength(6)
param prefix string = 'vi'

param location string = resourceGroup().location

@description('The one Google account allowed to sign in (the test Gmail first, then your real one).')
param ownerEmail string

param ownerName string = 'Solomon'

@description('Google OAuth client ID from your Google Cloud project.')
param googleClientId string = ''

@description('Your Microsoft Entra object ID (az ad signed-in-user show --query id -o tsv). Gets permission to set secrets.')
param deployerObjectId string

@description('Where budget alerts go.')
param alertEmail string

@description('Monthly Azure budget in US dollars.')
param monthlyBudgetUsd int = 25

@description('Monthly AI spending cap in US dollars, enforced by the server.')
param aiMonthlyCapUsd int = 10

@description('AI models. Change them here (or in deploy.config.json) without a code change.')
param aiFastModel string = 'claude-haiku-5-5'
param aiSmartModel string = 'claude-sonnet-5-5'

@description('AI prices in US dollars per million tokens, used for the spending cap. Check them against Anthropic\'s pricing page.')
param aiPrices object = {
  'claude-haiku-5-5': { in: json('0.1'), out: json('0.5'), longOver: 100000, longIn: json('0.5'), longOut: json('2.5') }
  'claude-sonnet-5-5': { in: 2, out: 10 }
}

param dailyCaptureLimit int = 300
param defaultTimeZone string = 'America/New_York'

@description('First day of the budget, yyyy-MM-01. Must not be in the past month.')
param budgetStartDate string = '${utcNow('yyyy-MM')}-01'

var suffix = uniqueString(resourceGroup().id)
var names = {
  logs: '${prefix}-logs-${suffix}'
  insights: '${prefix}-insights-${suffix}'
  storage: take(toLower('${prefix}st${suffix}'), 24)
  cosmos: '${prefix}-db-${suffix}'
  vault: take('${prefix}-kv-${suffix}', 24)
  plan: '${prefix}-plan-${suffix}'
  api: '${prefix}-api-${suffix}'
  mail: '${prefix}-mail-${suffix}'
}

// Built-in role IDs
var roles = {
  storageBlobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  keyVaultSecretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
  monitoringMetricsPublisher: '3913510d-42f4-4e42-8a64-420c390055eb'
}

// ---------- Monitoring ----------

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: names.logs
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: 1 }
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: names.insights
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    DisableLocalAuth: true
  }
}

// ---------- Storage ----------

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: names.storage
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
    defaultToOAuthAuthentication: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 14 }
    containerDeleteRetentionPolicy: { enabled: true, days: 14 }
  }
}

resource apiPackages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'api-packages'
}

resource mailPackages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'mail-packages'
}

resource exports 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'exports'
}

// Keep weekly exports for 90 days.
resource lifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    policy: {
      rules: [
        {
          name: 'expire-old-exports'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: ['blockBlob'], prefixMatch: ['exports/'] }
            actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 90 } } }
          }
        }
      ]
    }
  }
}

// ---------- Cosmos DB ----------

resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2024-11-15' = {
  name: names.cosmos
  location: location
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    enableFreeTier: true // only one free-tier account per subscription
    disableLocalAuth: true // no keys: only the app identities can get in
    disableKeyBasedMetadataWriteAccess: true
    minimalTlsVersion: 'Tls12'
    consistencyPolicy: { defaultConsistencyLevel: 'Session' }
    locations: [ { locationName: location, failoverPriority: 0, isZoneRedundant: false } ]
    backupPolicy: {
      type: 'Periodic'
      periodicModeProperties: {
        backupIntervalInMinutes: 1440
        backupRetentionIntervalInHours: 48
        backupStorageRedundancy: 'Local'
      }
    }
  }
}

resource database 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-11-15' = {
  parent: cosmos
  name: 'voiceinbox'
  properties: {
    resource: { id: 'voiceinbox' }
    options: { throughput: 400 } // inside the free tier's 1000 RU/s
  }
}

resource container 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-11-15' = {
  parent: database
  name: 'records'
  properties: {
    resource: {
      id: 'records'
      partitionKey: { paths: ['/pk'], kind: 'Hash' }
      defaultTtl: -1 // documents only expire when they set their own ttl
      indexingPolicy: {
        indexingMode: 'consistent'
        includedPaths: [ { path: '/*' } ]
        excludedPaths: [ { path: '/text/?' }, { path: '/body/?' }, { path: '/"_etag"/?' } ]
      }
    }
  }
}

// ---------- Key Vault ----------

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: names.vault
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
    publicNetworkAccess: 'Enabled'
  }
}

// You (the deployer) can create and change secrets. The apps get narrower,
// per-secret access in access.bicep.
resource deployerSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, deployerObjectId, roles.keyVaultSecretsOfficer)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsOfficer)
    principalId: deployerObjectId
    principalType: 'User'
  }
}

// ---------- Function apps ----------

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: names.plan
  location: location
  kind: 'functionapp'
  sku: { tier: 'FlexConsumption', name: 'FC1' }
  properties: { reserved: true }
}

var sharedSettings = [
  { name: 'AzureWebJobsStorage__accountName', value: storage.name }
  { name: 'AzureWebJobsStorage__credential', value: 'managedidentity' }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
  { name: 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING', value: 'Authorization=AAD' }
  { name: 'COSMOS_ENDPOINT', value: cosmos.properties.documentEndpoint }
  { name: 'COSMOS_DATABASE', value: 'voiceinbox' }
  { name: 'COSMOS_CONTAINER', value: 'records' }
  { name: 'KEY_VAULT_URL', value: vault.properties.vaultUri }
  { name: 'OWNER_EMAIL', value: ownerEmail }
  { name: 'OWNER_NAME', value: ownerName }
  { name: 'DEFAULT_TIME_ZONE', value: defaultTimeZone }
]

var mailHost = '${names.mail}.azurewebsites.net'

resource mailApp 'Microsoft.Web/sites@2024-04-01' = {
  name: names.mail
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    clientCertEnabled: false
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}mail-packages'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 512 }
      runtime: { name: 'node', version: '22' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: concat(sharedSettings, [
        { name: 'GOOGLE_CLIENT_ID', value: googleClientId }
        { name: 'APP_REDIRECT', value: 'voiceinbox://linked' }
        { name: 'MAIL_BASE_URL', value: 'https://${mailHost}' } // used to build the Google redirect address
      ])
    }
  }
}

resource apiApp 'Microsoft.Web/sites@2024-04-01' = {
  name: names.api
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    clientCertEnabled: false
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}api-packages'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { maximumInstanceCount: 40, instanceMemoryMB: 512 }
      runtime: { name: 'node', version: '22' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: concat(sharedSettings, [
        { name: 'MAIL_BASE_URL', value: 'https://${mailHost}' }
        { name: 'AI_PROVIDER', value: 'anthropic' }
        { name: 'AI_FAST_MODEL', value: aiFastModel }
        { name: 'AI_SMART_MODEL', value: aiSmartModel }
        { name: 'AI_PRICES', value: string(aiPrices) }
        { name: 'AI_MONTHLY_CAP_USD', value: string(aiMonthlyCapUsd) }
        { name: 'DAILY_CAPTURE_LIMIT', value: string(dailyCaptureLimit) }
        { name: 'EXPORT_STORAGE_URL', value: storage.properties.primaryEndpoints.blob }
      ])
    }
  }
}

// Both apps: run from their own storage containers and send telemetry.
resource apiStorageRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, apiApp.id, roles.storageBlobDataOwner)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.storageBlobDataOwner)
    principalId: apiApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource mailStorageRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, mailApp.id, roles.storageBlobDataOwner)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.storageBlobDataOwner)
    principalId: mailApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource apiMetricsRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: insights
  name: guid(insights.id, apiApp.id, roles.monitoringMetricsPublisher)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.monitoringMetricsPublisher)
    principalId: apiApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource mailMetricsRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: insights
  name: guid(insights.id, mailApp.id, roles.monitoringMetricsPublisher)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.monitoringMetricsPublisher)
    principalId: mailApp.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

// Cosmos DB data access (built-in "Data Contributor"; no keys exist).
var cosmosContributor = '${cosmos.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002'

resource apiCosmosRole 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-11-15' = {
  parent: cosmos
  name: guid(cosmos.id, apiApp.id, 'data-contributor')
  properties: {
    roleDefinitionId: cosmosContributor
    principalId: apiApp.identity.principalId
    scope: cosmos.id
  }
}

// You can download the weekly exports (read only).
resource deployerExportsRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, deployerObjectId, 'blob-reader')
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1')
    principalId: deployerObjectId
    principalType: 'User'
  }
}

// You, so that `npm run restore` can load a backup into a new container.
resource deployerCosmosRole 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-11-15' = {
  parent: cosmos
  name: guid(cosmos.id, deployerObjectId, 'data-contributor')
  properties: {
    roleDefinitionId: cosmosContributor
    principalId: deployerObjectId
    scope: cosmos.id
  }
}

resource mailCosmosRole 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-11-15' = {
  parent: cosmos
  name: guid(cosmos.id, mailApp.id, 'data-contributor')
  properties: {
    roleDefinitionId: cosmosContributor
    principalId: mailApp.identity.principalId
    scope: cosmos.id
  }
}

// ---------- Spending ----------

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: '${prefix}-monthly-budget'
  properties: {
    category: 'Cost'
    amount: monthlyBudgetUsd
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStartDate }
    notifications: {
      actual80: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 80
        thresholdType: 'Actual'
        contactEmails: [alertEmail]
      }
      forecast100: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: [alertEmail]
      }
    }
  }
}

output apiAppName string = apiApp.name
output mailAppName string = mailApp.name
output apiBaseUrl string = 'https://${apiApp.properties.defaultHostName}'
output mailBaseUrl string = 'https://${mailHost}'
output googleRedirectUri string = 'https://${mailHost}/api/oauth/callback'
output vaultName string = vault.name
output apiPrincipalId string = apiApp.identity.principalId
output mailPrincipalId string = mailApp.identity.principalId
