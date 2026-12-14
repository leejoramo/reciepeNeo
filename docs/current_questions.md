* what is the purpose of [[app/runtime_schemas/content-definition.schema.json]]? In our other project formMakerNeo, we used the `runtime_schemas` to keep the smartsheet ids in sync between running in Developement and Produciton, and to update any other changes. Do we need this in recipeNeo?
* do we have any vendor provided client JS files under the [[public/]] directory stucture or else where? Should they be in a [[public/vendor/js]] directory?
* Are all of our own client side JS files compliled from Typescript? 
* Are we effectively using Zod authenticion with full server side and client side coverage without duplicating code?


# New Authentication Ideas

* If OICD fails, we redirect to offer a to our site. We offer to allow username/password authentication or offer to send a One-Time-Password via email. We will use a dedicated FastMail SMTP authentication code to send. Why would this be a good idea or bad?

* Unauthenticated RSS feeds secured by a token should be protected by the user having logged in during the last X days. (this will be configurable.) If they have not logged in, they should recieve a message in the feed to that they need to login. This should not harm the feeds GUIDs or other permananet ids.

* we should also review RSS feeds for how we maintain GUIDs or other ID's so that we never reset them and resend messages as new.

## Logging

* in the [[app/src/logger.ts]] should we be logging any of this to our database?

* if we log messages to the database, how do we keep the database to reasonable sizes?

## Server maintance and protections

* how can we have the application monitor itself for disk space, CPU, bandwidth usage?

* what guards should we add to prevent denial of service attacks?

## content

* should we have the all content *.md files include a GUID that will follow the file through moves. This could be useful on the database side for other purposes. Could it be the source of the RSS item ids?

  * in [[app/src/content/typeRegistry.ts]] we register content types like below. Is there a good reason why attributes like `id`, `label`,  `pluralLabel`,  `defaultView`,  `allowedViews`,  `editorTemplate` and maybe others are not defined in the schema file [[app/src/modules/procedure/schema.json]]

  ```
  registerContentType({
    id: 'recipe',
    label: 'Recipe',
    pluralLabel: 'Recipes',
    defaultView: 'recipe',
    allowedViews: ['recipe', 'slideshow'],
    editorTemplate: 'editor_recipe.pug',
    getSchema: () => loadSchemaContentType('recipes').definition,
    getWorkflow: () => loadSchemaContentType('recipes').workflow,
  })
  ```

* Do our content types comply with the Dublin Core Standards? Where do we fall short? What metadata should we add or refactor? We do NOT need full compliance, but we should try to comply with field nameing conventions, and coverage as much as possible.
