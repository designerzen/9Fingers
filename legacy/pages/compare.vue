<template>
  <section>
    <h1>Hello {{ name }}!</h1>
    <ul>
      <li v-for="(image,index) in images" :key="index">

         <nuxt-link :to="'/image/'+image">
          <img :src="'/images/'+image" :alt="image">
          <img :src="'/vectors/'+vectors[index]" :alt="vectors[index]">
        </nuxt-link>
      </li>
      
    </ul>
  </section>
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

  // called every time before loading the component 
  async asyncData ({ params,app }) {

    // api/list
    const vectors = await app.$axios.$get('http://localhost:3000/api/list/vectors')
    const images = await app.$axios.$get('http://localhost:3000/api/list/images')

    return { 
      name: 'SVGS',
      vectors:vectors.vectors, 
      images:images.images 
    }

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
ul,li{
  margin:0;
  padding:0;
}

</style>