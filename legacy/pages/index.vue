<template>

  <header>
    <h1>{{ name }}!</h1>
    <nav class="sidebar">
      <ul>
        <!-- links to other nuxt routes -->
        <li><nuxt-link :to="'/images'">Images</nuxt-link></li>
        <li><nuxt-link :to="'/svgs'">SVGs</nuxt-link></li>

      </ul>
    </nav>

  </header>

</template>

<script>
export default {
/*
asyncData 	The most important key. It can be asynchronous and receives the context as argument. Please read the async data documentation to learn how it works.
fetch 	Used to fill the store before rendering the page. It's like the data method, except it doesn't set the component data. See the API Pages fetch documentation.
head 	Set specific <meta> tags for the current page. See API Pages head documentation.
layout 	Specify a layout defined in the layouts directory. See API Pages layout documentation.
transition 	Set a specific transition for the page. See API Pages transition.
scrollToTop 	Boolean (default: false). Specify if you want the page to scroll to the top before rendering the page. It's used for nested routes.
validate 	Validator function for dynamic routes.
middleware 	Set middleware for this page. The middleware will be called before rendering the page. See routes middleware.
*/
  asyncData (context) {
    // called every time before loading the component
    return { name: 'World' }
  },
//   fetch () {
//     // The `fetch` method is used to fill the store before rendering the page
//   },
//   head () {
//     // Set Meta Tags for this Page
//   }

}
</script>

<style scoped>

</style>