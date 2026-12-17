<template>

    <div id="app">
        <h1>{{ msg }}</h1>

        Links to all of the endpoints determined by the server...
        
    </div>

</template>

<script>
export default {
    name: 'app',
    data () {
        return {
            msg: 'Welcome to Your Vue.js App!'
        }
    }
}
</script>


<style lang="scss">
    #app {
        color: #56b983;
    }
</style>